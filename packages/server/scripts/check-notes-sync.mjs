/**
 * Chequeo de las notas que dos PCs tienen (§13.16): lo que se edita en una llega a
 * la otra, y lo ultimo sale al cerrar la app.
 *
 *   npx tsx scripts/check-notes-sync.mjs
 *
 * Lo que se rompe en silencio: pisar lo que se escribio en una PC con lo de la
 * otra, que una nota vaya y venga sin terminar nunca, tomar por nueva una version
 * vieja, cambiarle el texto a quien esta escribiendo, borrar una imagen que el
 * deshacer necesita, y que lo ultimo se quede en la PC que se cerro.
 *
 * Las dos PCs comparten la carpeta del respaldo y **nunca estan abiertas a la
 * vez**: asi trabaja el usuario, y asi tiene que andar. No lanza una CLI ni lee el
 * historial real: todo vive en una carpeta temporal propia.
 */

import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = await mkdtemp(path.join(os.tmpdir(), 'aw-notes-sync-'));
const home = path.join(root, 'home');
await mkdir(home, { recursive: true });
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.APPDATA = path.join(root, 'appdata');
process.env.LOCALAPPDATA = path.join(root, 'localappdata');
process.env.XDG_CONFIG_HOME = path.join(root, 'xdg');
process.env.CODEX_HOME = path.join(root, 'codex');

const shared = await import('@agent-workbench/shared');
const { NotesStore } = await import('../src/notes-store.ts');
const { mergeNoteTexts } = await import('../src/note-text-merge.ts');
const sync = await import('../src/vault/notes-sync.ts');
const notesCopy = await import('../src/vault/notes-copy.ts');
const vaultPaths = await import('../src/vault/paths.ts');
const { VaultService } = await import('../src/vault/service.ts');
const { VaultCatalog } = await import('../src/vault/catalog.ts');
const { NOTES_CALM_MS, NOTES_RETRY_MS } = await import('../src/vault/writer.ts');
const { DEFAULT_WRITE_DEPS } = await import('../src/vault/write.ts');

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'OK   ' : 'FALLO'} ${label}${!ok && extra ? ` | ${extra}` : ''}`);
  if (!ok) failures += 1;
};
const show = (value) => JSON.stringify(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const exists = (file) => stat(file).then(() => true, () => false);
const turn = () => new Promise((resolve) => setImmediate(resolve));
async function waitFor(condition, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await condition()) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
/** Otro PNG: la misma firma, otros bytes. */
const pngOf = (text) => Buffer.concat([PNG, Buffer.from(text)]);
const hashOf = (bytes) => createHash('sha256').update(bytes).digest('hex');
const assetOf = (bytes) => `${hashOf(bytes)}.png`;

// ---------------------------------------------------------------------------
// 1. Que se decide de una nota que tienen las dos
// ---------------------------------------------------------------------------

const imageOf = (name) => ({ mediaType: 'image/png', bytes: 10, asset: `${hashOf(Buffer.from(name))}.png` });
const fileOf = (name, text = name) => ({ name, bytes: 10, asset: `${hashOf(Buffer.from(text))}.bin` });
const version = (text, updatedAt, extra = {}) => ({ text, images: [], files: [], updatedAt, ...extra });
const { decideByBase, decideByVersion, mergeVersions, contentKey, clashNoteId, closedElsewhere, compareVectors, joinVectors, bumpVector } = sync;
const kind = (local, remote, base) => decideByBase(local, remote, base).kind;

{
  const v0 = version('a\nb\nc', 100);
  check('1 lo mismo en las dos es lo mismo, aunque la fecha sea otra', kind(version('x', 5), version('x', 9), null) === 'same');
  check('1 sin base gana la mas nueva: la de la otra', kind(version('mia', 5), version('suya', 9), null) === 'adopt');
  check('1 sin base gana la mas nueva: la de aca, y la otra la tomara', kind(version('mia', 9), version('suya', 5), null) === 'none');
  check('1 sin base y con la misma fecha no se toca nada', kind(version('mia', 5), version('suya', 5), null) === 'none');
  check('1 cambio solo la otra: se toma', kind(v0, version('a\nb', 200), v0) === 'adopt');
  check('1 cambio solo esta: la toma la otra', kind(version('a\nb', 200), v0, v0) === 'none');
  const both = decideByBase(version('b\nc', 200), version('a\nb\nc\nd', 300), v0);
  check('1 cambiaron las dos en lineas distintas: se juntan', both.kind === 'merge' && both.content.text === 'b\nc\nd', show(both));
  const clash = decideByBase(version('a\nMIA\nc', 200), version('a\nSUYA\nc', 300), v0);
  check('1 cambiaron las dos la misma linea: chocan y gana la mas nueva', clash.kind === 'clash' && clash.winner === 'remote', show(clash));
  check('1 y al reves', decideByBase(version('a\nMIA\nc', 300), version('a\nSUYA\nc', 200), v0).winner === 'local');
  check('1 una version de la otra mas vieja que la base no es un cambio (un sincronizador atrasado)',
    kind(v0, version('vieja', 50), v0) === 'none' && kind(version('a\nb', 200), version('vieja', 50), v0) === 'none');
  check('1 una de aca mas vieja que la base tampoco (un notes.json repuesto a mano): se toma la de la otra',
    kind(version('vieja', 50), version('a\nb', 200), v0) === 'adopt');
  check('1 una de aca mas vieja que la base no le gana a la que la otra ya tenia', kind(version('vieja', 50), v0, v0) === 'none');
  // Con otra fecha y el mismo contenido no cambio nada.
  check('1 la otra con otra fecha y el mismo contenido que la base no cambio', kind(version('a\nb', 200), version('a\nb\nc', 400), v0) === 'none');
  check('1 y esta con otra fecha y el mismo contenido que la base tampoco', kind(version('a\nb\nc', 400), version('a\nb', 200), v0) === 'adopt');

  const withImages = version('t', 100, { images: [imageOf('uno'), imageOf('dos')], files: [fileOf('a.txt')] });
  check('1 una imagen de mas es otra version', kind(withImages, version('t', 200, { images: [imageOf('uno'), imageOf('dos'), imageOf('tres')], files: [fileOf('a.txt')] }), withImages) === 'adopt');
  check('1 un archivo con otro nombre es otra version', kind(withImages, { ...withImages, updatedAt: 200, files: [{ ...fileOf('a.txt'), name: 'b.txt' }] }, withImages) === 'adopt');
  const mine = { ...withImages, updatedAt: 200, images: [imageOf('dos')] };
  const theirs = { ...withImages, updatedAt: 300, images: [imageOf('uno'), imageOf('dos'), imageOf('tres')], files: [] };
  const joined = mergeVersions(withImages, mine, theirs);
  check('1 se juntan tambien imagenes y archivos: lo que una quito se va, lo que la otra agrego entra',
    same(joined?.images, [imageOf('dos'), imageOf('tres')]) && same(joined?.files, []), show(joined));
  check('1 juntar da lo mismo en las dos PCs', same(mergeVersions(withImages, mine, theirs), mergeVersions(withImages, theirs, mine)));
  const adds = [version('a\nb\nc\nmia', 200), version('a\nb\nc\nsuya', 300)];
  check('1 dos agregados en el mismo lugar quedan en el mismo orden en las dos PCs: primero el mas viejo',
    mergeVersions(v0, adds[0], adds[1])?.text === 'a\nb\nc\nmia\nsuya' && mergeVersions(v0, adds[1], adds[0])?.text === 'a\nb\nc\nmia\nsuya',
    show([mergeVersions(v0, adds[0], adds[1]), mergeVersions(v0, adds[1], adds[0])]));
  const sameDate = [version('x', 200), version('y', 200)];
  check('1 con la misma fecha las dos PCs eligen la misma',
    decideByBase(sameDate[0], sameDate[1], version('base', 100)).winner !== decideByBase(sameDate[1], sameDate[0], version('base', 100)).winner);
  const twice = version('t', 100, { images: [imageOf('uno'), imageOf('uno')] });
  check('1 la misma imagen dos veces son dos', same(mergeVersions(twice, { ...twice, updatedAt: 200, images: [imageOf('uno')] }, { ...twice, updatedAt: 300, text: 'u' })?.images, [imageOf('uno')]));
  const once = version('t', 100, { images: [imageOf('uno')] });
  check('1 y agregar otra vez la misma imagen es agregar una', same(mergeVersions(once, { ...once, updatedAt: 200, text: 'u' }, { ...once, updatedAt: 300, images: [imageOf('uno'), imageOf('uno')] })?.images, [imageOf('uno'), imageOf('uno')]));
  const many = (count, name) => Array.from({ length: count }, (_, index) => imageOf(`${name}${index}`));
  check('1 si juntas no caben las imagenes, chocan',
    mergeVersions(version('t', 1), version('t', 2, { images: many(15, 'a') }), version('t', 3, { images: many(15, 'b') })) === null);
  const long = 'x'.repeat(shared.MAX_NOTE_TEXT_CHARS - 10);
  check('1 si juntos no cabe el texto, chocan',
    mergeVersions(version('', 1), version(`${long}\n`, 2), version(`${long}y\n`, 3)) === null);
  check('1 los acentos y los emoji se juntan enteros', mergeNoteTexts('uno\ndos', 'uno\ndos\ncañón 🙂', 'ñandú\nuno\ndos') === 'ñandú\nuno\ndos\ncañón 🙂');

  const id = clashNoteId('nota', clash.winner === 'remote' ? version('a\nMIA\nc', 200) : v0);
  check('1 la nota aparte tiene un id valido que sale de lo que dice',
    shared.isValidNoteId(id) && id === clashNoteId('nota', version('a\nMIA\nc', 999)) && id !== clashNoteId('otra', version('a\nMIA\nc', 200)) && id !== clashNoteId('nota', v0), id);
  check('1 la clave de un contenido no mira ids, fechas ni tipos', contentKey({ ...version('t', 1), images: [{ ...imageOf('uno'), imageId: 'x' }] }) === contentKey(version('t', 9, { images: [imageOf('uno')] })));
  // Con las ediciones que incluye cada version.
  const D = 'ESCRITORIO-a1b2c3d4';
  const L = 'Laptop-b1b2c3d4';
  const at = (content, vector) => ({ ...content, vector });
  const order = (a, b) => compareVectors(a, b);
  check('1 ediciones: iguales, antes, despues y cada una con algo que a la otra le falta',
    order({ [D]: 1 }, { [D]: 1 }) === 'equal' && order({}, {}) === 'equal' && order({ [D]: 1 }, { [D]: 2 }) === 'before' && order({ [D]: 1 }, { [D]: 1, [L]: 1 }) === 'before' &&
    order({ [D]: 2 }, { [D]: 1 }) === 'after' && order({ [D]: 2 }, { [D]: 1, [L]: 1 }) === 'concurrent' && order({ [D]: 1 }, { [L]: 1 }) === 'concurrent');
  check('1 juntar cuentas se queda con la mayor de cada PC', same(joinVectors({ [D]: 2, [L]: 1 }, { [D]: 1, [L]: 3 }), { [D]: 2, [L]: 3 }));
  check('1 una edicion mas no repite un numero que ya se publico', same(bumpVector({ [D]: 2, [L]: 1 }, D), { [D]: 3, [L]: 1 }) && same(bumpVector({}, D), { [D]: 1 }) && same(bumpVector({ [D]: 2 }, D, 7), { [D]: 8 }));
  const sv0 = at(v0, { [D]: 1 });
  const byVersion = (local, remote, history = [local]) => decideByVersion(local, remote, history);
  check('1 la otra incluye todas las de esta: se toma, aunque sea de fecha mas vieja', byVersion(sv0, at(version('a\nb', 1), { [D]: 1, [L]: 1 })).kind === 'adopt');
  check('1 esta incluye todas las de la otra: nada, aunque la otra sea de fecha mas nueva', byVersion(at(version('a\nb', 1), { [D]: 2 }), at(version('a\nb\nc', 999), { [D]: 1 })).kind === 'none');
  check('1 lo mismo es lo mismo, incluya lo que incluya', byVersion(at(v0, { [D]: 5 }), at(v0, { [L]: 9 })).kind === 'same');
  const mineV = at(version('b\nc', 200), { [D]: 2 });
  const theirsV = at(version('a\nb\nc\nd', 300), { [D]: 1, [L]: 1 });
  const joinedV = byVersion(mineV, theirsV, [sv0, mineV]);
  check('1 a cada una le falta algo de la otra: se juntan desde la ultima que las dos incluyen', joinedV.kind === 'merge' && joinedV.content.text === 'b\nc\nd', show(joinedV));
  check('1 la otra PC llega a lo mismo', same(byVersion(theirsV, mineV, [sv0, theirsV]), joinedV));
  const viaLaptop = at(version('a\nb\nc\nd\ne', 400), { [D]: 2, [L]: 1 });
  check('1 ida y vuelta: lo que sigue alla desde lo de aca no es un choque', byVersion(at(version('a\nb\nc\nd', 300), { [D]: 2 }), viaLaptop, [sv0, at(version('a\nb\nc\nd', 300), { [D]: 2 })]).kind === 'adopt');
  check('1 sin ninguna version en comun guardada, chocan: no se inventa de donde salieron', byVersion(mineV, theirsV, [mineV]).kind === 'clash');
  check('1 desde una version mas vieja que la que tienen en comun no se junta: volveria lo borrado despues', byVersion(at(version('b\nc\nd', 50), { [D]: 3 }), at(version('a\nb\nc\nx', 60), { [D]: 2, [L]: 1 }), [at(version('a\nb\nc', 10), { [D]: 1 }), at(version('b\nc\nd', 50), { [D]: 3 })]).kind === 'clash');
  check('1 la base es la mas nueva que la otra incluye, no la primera', byVersion(at(version('1\n2\n3\nx', 50), { [D]: 4 }), at(version('0\n1\n2\n3', 60), { [D]: 3, [L]: 1 }),
    [at(version('1', 10), { [D]: 1 }), at(version('1\n2', 20), { [D]: 2 }), at(version('1\n2\n3', 30), { [D]: 3 }), at(version('1\n2\n3\nx', 50), { [D]: 4 })]).content?.text === '0\n1\n2\n3\nx');
  check('1 la misma cuenta con otro contenido no se toma por igual: chocan', byVersion(at(version('x', 1), { [D]: 1 }), at(version('y', 2), { [D]: 1 }), []).kind === 'clash');
  check('1 si juntas dan lo de la otra, se toma la suya', byVersion(at(version('a\nb\nc\nd', 200), { [D]: 2 }), at(version('a\nb\nc\nd\ne', 300), { [D]: 1, [L]: 1 }), [at(version('a\nb\nc\nd', 100), { [D]: 1 }), at(version('a\nb\nc\nd', 200), { [D]: 2 })]).kind === 'adopt');

  const peers = [{ host: 'B', closed: ['n1', 'n2'], notes: [] }, { host: 'C', closed: ['n2', 'n9'], notes: [] }];
  check('1 cerradas en otra: solo las que esta PC tiene, una vez, menos las conservadas',
    same(closedElsewhere(['n1', 'n2', 'n3'], peers, new Set(['n1'])), [{ noteId: 'n2', host: 'B' }]), show(closedElsewhere(['n1', 'n2', 'n3'], peers, new Set(['n1']))));
}

// ---------------------------------------------------------------------------
// 2. Lo que esta PC sabe de las notas que comparte
// ---------------------------------------------------------------------------

{
  const file = path.join(root, 'estado', 'notes-sync.json');
  const SELF = 'ESCRITORIO-a1b2c3d4';
  const PEER = 'LAPTOP-a1b2c3d4';
  const { NotesSyncState } = sync;
  const stamped = (content, vector) => ({ ...content, vector });
  const entry = (noteId, content, extra = {}) => ({ noteId, createdAt: 1, ...content, ...extra });
  const open = async (at = file) => {
    const state = new NotesSyncState(at);
    await state.load();
    return state;
  };

  const state = await open();
  await state.save();
  check('2 sin nada que guardar no se escribe el archivo', !(await exists(file)));
  check('2 la primera vez que se publica una nota es la edicion 1 de esta PC', same(state.stamp(SELF, entry('n1', version('uno', 10)), null), { [SELF]: 1 }));
  check('2 publicarla otra vez igual no suma nada', same(state.stamp(SELF, entry('n1', version('uno', 10)), null), { [SELF]: 1 }) && state.history('n1').length === 1);
  check('2 con otro contenido es una edicion mas', same(state.stamp(SELF, entry('n1', version('uno dos', 20)), null), { [SELF]: 2 }) && state.history('n1').length === 2);
  check('2 tambien si cambio solo una imagen', same(state.stamp(SELF, entry('n1', version('uno dos', 30, { images: [imageOf('x')] })), null), { [SELF]: 3 }));
  check('2 una mas vieja que la anotada no es una edicion: es la version de antes', same(state.stamp(SELF, entry('n1', version('uno', 10)), null), { [SELF]: 1 }) && state.current('n1').vector[SELF] === 3);
  check('2 y si no se la conoce, no dice que incluye nada', same(state.stamp(SELF, entry('n1', version('otra cosa', 5)), null), {}) && state.current('n1').vector[SELF] === 3);
  state.record('n2', stamped(version('dos', 20), { [PEER]: 4 }));
  check('2 lo que se tomo de otra PC se publica con sus ediciones', same(state.stamp(SELF, entry('n2', version('dos', 20)), null), { [PEER]: 4 }));
  check('2 y editarlo suma la de esta', same(state.stamp(SELF, entry('n2', version('dos y mas', 25)), null), { [PEER]: 4, [SELF]: 1 }));
  state.record('n2', stamped(version('dos y mas', 25), { [PEER]: 9, [SELF]: 1 }));
  check('2 el mismo contenido con mas ediciones no es otra version', state.history('n2').length === 2 && same(state.current('n2').vector, { [PEER]: 9, [SELF]: 1 }));
  state.learn('n2', stamped(version('de alla', 30), { [PEER]: 10 }));
  check('2 lo que existe en otra PC se aprende sin ser la de ahora, una vez', same(state.current('n2').vector, { [PEER]: 9, [SELF]: 1 }) && state.history('n2').length === 3 &&
    (state.learn('n2', stamped(version('de alla', 30), { [PEER]: 10 })), state.history('n2').length === 3));
  const lost = await open(path.join(root, 'estado', 'perdido.json'));
  check('2 si el archivo se perdio, las ediciones salen de lo publicado, y la siguiente no repite un numero',
    same(lost.stamp(SELF, entry('n1', version('uno', 10)), entry('n1', version('uno', 10), { version: { [SELF]: 7, [PEER]: 2 } })), { [SELF]: 7, [PEER]: 2 }) &&
    same(lost.stamp(SELF, entry('n3', version('nuevo texto', 50)), entry('n3', version('publicado', 40), { version: { [SELF]: 7 } })), { [SELF]: 8 }));
  const behind = await open(path.join(root, 'estado', 'atrasado.json'));
  behind.record('n4', stamped(version('v5', 10), { [SELF]: 5 }));
  check('2 ni si el archivo quedo atrasado respecto de lo publicado', same(behind.stamp(SELF, entry('n4', version('v5 editada', 20)), entry('n4', version('v9', 15), { version: { [SELF]: 9 } })), { [SELF]: 10 }));
  for (let index = 0; index < sync.MAX_VERSIONS + 20; index += 1) state.record('n5', stamped(version(`texto ${index}`, index), { [SELF]: index + 1 }));
  check('2 las versiones tienen tope y quedan las mas nuevas', state.history('n5').length === sync.MAX_VERSIONS && state.current('n5').text === `texto ${sync.MAX_VERSIONS + 19}`);
  for (let index = 0; index < 8; index += 1) state.record('n6', stamped(version(`${index}${'x'.repeat(99_000)}`, index), { [SELF]: index + 1 }));
  check('2 y tambien por lo que pesan, pero la de ahora siempre queda', state.history('n6').length === Math.floor(sync.MAX_VERSIONS_CHARS / 99_001) && state.current('n6').vector[SELF] === 8, String(state.history('n6').length));

  const seen = stamped(version('uno', 10, { images: [imageOf('uno')], files: [fileOf('a.txt')] }), { [PEER]: 2 });
  state.setBase(PEER, 'n1', seen);
  state.keep('n2');
  await state.save();
  const again = await open();
  check('2 se guarda y se vuelve a leer igual',
    same(again.base(PEER, 'n1'), seen) && same([...again.kept()], ['n2']) && again.base('OTRA-a1b2c3d4', 'n1') === null &&
    ['n1', 'n2', 'n5', 'n6'].every((noteId) => same(again.history(noteId), state.history(noteId))), show(again.history('n2')));
  const before = (await stat(file)).mtimeMs;
  again.setBase(PEER, 'n1', seen);
  again.record('n2', again.current('n2'));
  again.keep('n2');
  await again.save();
  check('2 guardar lo mismo no reescribe', (await stat(file)).mtimeMs === before);
  check('2 de donde pueden salir dos versiones: las de aca y la ultima vista en cada PC', again.ancestors('n1').length === again.history('n1').length + 1 && same(again.ancestors('n1')[0], seen));
  again.setBase(PEER, 'n1', { ...seen, vector: { [PEER]: 3 } });
  check('2 la misma con otras ediciones si se anota', same(again.base(PEER, 'n1').vector, { [PEER]: 3 }));
  again.prune(new Set(['n1']));
  await again.save();
  const pruned = await open();
  check('2 se olvida lo que esta PC ya no tiene', pruned.history('n2').length === 0 && pruned.history('n1').length > 0 && pruned.base(PEER, 'n1') !== null && pruned.kept().size === 0);

  const good = { text: 'si', images: [], files: [], updatedAt: 3 };
  await writeFile(file, JSON.stringify({ version: 1,
    notes: {
      buena: [{ ...good, vector: { [SELF]: 1 } }, { ...good, vector: { '../x': 1 } }, { ...good, vector: { [SELF]: 0 } }, { ...good, vector: { [SELF]: 'mil' } }, { ...good }],
      '../fuera': [{ ...good, vector: { [SELF]: 1 } }], rara: 'texto',
    },
    peers: {
      [PEER]: { buena: good, 'con-cuenta': { ...good, vector: { [SELF]: 2 } }, 'cuenta-rara': { ...good, vector: { '../x': 2 } }, '../fuera': good, 'sin-fecha': { text: 'no', images: [], files: [] }, 'asset-ruta': { ...good, images: [{ mediaType: 'image/png', bytes: 1, asset: '../../x.png' }] } },
      '../otra': { n1: good },
    }, kept: ['n1', '../fuera', 7] }));
  const tampered = await open();
  check('2 de un archivo manipulado entra solo lo valido',
    tampered.history('buena').length === 1 && tampered.history('../fuera').length === 0 && tampered.history('rara').length === 0 &&
    same(tampered.base(PEER, 'buena').vector, {}) && same(tampered.base(PEER, 'con-cuenta').vector, { [SELF]: 2 }) && same(tampered.base(PEER, 'cuenta-rara').vector, {}) && tampered.base(PEER, '../fuera') === null && tampered.base(PEER, 'sin-fecha') === null &&
    tampered.base(PEER, 'asset-ruta') === null && tampered.base('../otra', 'n1') === null && same([...tampered.kept()], ['n1']), show(tampered.history('buena')));
  await writeFile(file, JSON.stringify({ version: 9, peers: { algo: 1 } }));
  const future = await open();
  future.setBase(PEER, 'n1', stamped(version('uno', 10), {}));
  await future.save();
  check('2 una version que no se conoce no se lee ni se pisa',
    future.base(PEER, 'n1')?.text === 'uno' && JSON.parse(await readFile(file, 'utf8')).version === 9);
  await writeFile(file, '{ roto');
  const broken = await open();
  check('2 un archivo roto es como no saber nada', broken.base(PEER, 'n1') === null && broken.current('n1') === null);
  const full = new NotesSyncState(path.join(root, 'estado', 'lleno.json'), { ...DEFAULT_WRITE_DEPS, rename: async () => { throw Object.assign(new Error('lleno'), { code: 'ENOSPC' }); } });
  full.setBase(PEER, 'n1', stamped(version('uno', 10), {}));
  const failed = await full.save().then(() => false, () => true);
  const retried = await full.save().then(() => false, () => true);
  check('2 si el disco no lo toma, lanza y lo vuelve a intentar', failed && retried);
}

// ---------------------------------------------------------------------------
// 3. El almacen: cambiar una nota sin teclearla
// ---------------------------------------------------------------------------

const openStores = [];
const storeAt = async (name) => {
  const store = new NotesStore(path.join(root, name, 'notes.json'), path.join(root, name, 'notes-images'));
  await store.load();
  openStores.push(store);
  return store;
};
const imagesOnDisk = async (name) => (await readdir(path.join(root, name, 'notes-images')).catch(() => [])).filter((entry) => entry !== 'files').sort();
const filesOnDisk = async (name) => (await readdir(path.join(root, name, 'notes-images', 'files')).catch(() => [])).sort();

{
  const N = 'nota-3';
  const store = await storeAt('almacen');
  let replaced = 0;
  store.onReplaced(() => (replaced += 1));
  store.create(N, 1_000);
  store.update(N, 'primera', 2_000);
  check('3 una edicion va despues de la version que edita aunque el reloj diga otra cosa',
    store.update(N, 'segunda', 5) === true && store.get(N).updatedAt === 2_001, String(store.get(N).updatedAt));
  check('3 y con el reloj al dia, la del reloj', store.update(N, 'tercera', 9_000) && store.get(N).updatedAt === 9_000);
  const old = await store.addImage(N, 'image/png', PNG.toString('base64'), 9_100);
  const kept = await store.addFile(N, 'queda.txt', Buffer.from('queda').toString('base64'), 9_200);
  const gone = await store.addFile(N, 'se-va.txt', Buffer.from('se va').toString('base64'), 9_300);
  const at = () => ({ text: store.get(N).text, updatedAt: store.get(N).updatedAt });

  check('3 si la nota no es la que se miro, no se toca',
    (await store.replace(N, { text: 'otra', updatedAt: 9_300 }, { text: 'x', images: [], files: [], updatedAt: 10_000 }, { host: 'LAPTOP' })) === false &&
    (await store.replace(N, { text: 'tercera', updatedAt: 1 }, { text: 'x', images: [], files: [], updatedAt: 10_000 }, { host: 'LAPTOP' })) === false &&
    store.get(N).text === 'tercera' && replaced === 0);
  const diskBefore = [...(await imagesOnDisk('almacen')), ...(await filesOnDisk('almacen'))];
  const stale = store.replace(N, at(), { text: 'x', images: [{ mediaType: 'image/png', bytes: pngOf('nueva') }], files: [], updatedAt: 10_000 }, { host: 'LAPTOP' });
  store.update(N, 'una tecla en el medio', 9_400);
  check('3 una tecla mientras se escriben los archivos nuevos gana, y lo escrito se va',
    (await stale) === false && store.get(N).text === 'una tecla en el medio' && same([...(await imagesOnDisk('almacen')), ...(await filesOnDisk('almacen'))], diskBefore),
    show(await imagesOnDisk('almacen')));

  const ok = await store.replace(N, at(), {
    text: 'la de la laptop',
    images: [{ mediaType: 'image/png', bytes: pngOf('nueva') }],
    files: [{ fileId: kept.fileId }, { name: 'nuevo.pdf', bytes: Buffer.from('%PDF') }, { name: 'virus.exe', bytes: Buffer.from('MZ') }],
    updatedAt: 20_000,
  }, { host: 'LAPTOP' });
  const now = store.get(N);
  const listed = store.list().find((note) => note.noteId === N);
  check('3 el reemplazo pone texto, imagenes, archivos y fecha; un ejecutable no entra',
    ok && now.text === 'la de la laptop' && now.images.length === 1 && same(now.files.map((file) => file.name), ['queda.txt', 'nuevo.pdf']) && now.updatedAt === 20_000 && replaced === 1, show(now));
  check('3 la lista dice de donde llego y que es un reemplazo, y nada mas',
    same(listed.from, { host: 'LAPTOP' }) && typeof listed.rev === 'number' && !('previous' in listed) && !JSON.stringify(store.list()).includes('una tecla en el medio'), show(listed));
  check('3 pasa el parser de la web', same(shared.parseNote(JSON.parse(JSON.stringify(listed))), JSON.parse(JSON.stringify(listed))), show(shared.parseNote(listed)));
  check('3 lo de antes sigue en disco, para deshacer', (await imagesOnDisk('almacen')).length === 2 && (await filesOnDisk('almacen')).length === 3, show(await filesOnDisk('almacen')));
  check('3 una imagen que ya no es de la nota no se lee, aunque siga en disco', (await store.readImage(old.imageId)) === null);

  await store.flush();
  const reread = await storeAt('almacen');
  check('3 se puede deshacer despues de reiniciar', same(reread.list()[0].from, { host: 'LAPTOP' }) && reread.list()[0].rev === undefined);
  check('3 deshacer vuelve al texto, las imagenes y los archivos de antes, como una edicion de esta PC',
    (await reread.undo(N, 5)) && reread.get(N).text === 'una tecla en el medio' && reread.get(N).images[0].imageId === old.imageId &&
    same(reread.get(N).files.map((file) => file.fileId), [kept.fileId, gone.fileId]) && reread.get(N).updatedAt === 20_001, show(reread.get(N)));
  check('3 y se va de disco lo que habia llegado',
    (await imagesOnDisk('almacen')).length === 1 && (await filesOnDisk('almacen')).length === 2 && reread.list()[0].from === undefined, show(await filesOnDisk('almacen')));
  check('3 deshacer otra vez no hace nada', (await reread.undo(N)) === false && (await reread.undo('no-existe')) === false);

  // Editar acepta lo que llego.
  const put = (text, images = []) => reread.replace(N, { text: reread.get(N).text, updatedAt: reread.get(N).updatedAt }, { text, images, files: [], updatedAt: reread.get(N).updatedAt + 1 }, { host: 'LAPTOP' });
  await put('dos', [{ mediaType: 'image/png', bytes: pngOf('dos') }]);
  check('3 (control) lo de antes esta guardado', (await imagesOnDisk('almacen')).length === 2 && reread.list()[0].from !== undefined);
  await put('tres', [{ mediaType: 'image/png', bytes: pngOf('tres') }]);
  check('3 se guarda una sola version de antes: los archivos de la anterior se van',
    (await waitFor(async () => (await imagesOnDisk('almacen')).length === 2)) && (await filesOnDisk('almacen')).length === 0, show([await imagesOnDisk('almacen'), await filesOnDisk('almacen')]));
  reread.update(N, 'tres, editada aca');
  check('3 editar acepta lo que llego: ya no se deshace, y lo de antes se va de disco',
    (await waitFor(async () => (await imagesOnDisk('almacen')).length === 1)) && reread.list()[0].from === undefined && (await reread.undo(N)) === false);
  await reread.replace(N, { text: reread.get(N).text, updatedAt: reread.get(N).updatedAt }, { text: 'cuatro', images: [{ imageId: reread.get(N).images[0].imageId }], files: [], updatedAt: 90_000 }, { host: 'LAPTOP' });
  const image = reread.get(N).images[0];
  check('3 quitar una imagen que la version de antes tambien tenia la borra una sola vez y la nota sigue', (await reread.removeImage(N, image.imageId)) && reread.get(N).images.length === 0 && (await imagesOnDisk('almacen')).length === 0);
  await put('cinco', [{ mediaType: 'image/png', bytes: pngOf('cinco') }]);
  await put('seis', [{ mediaType: 'image/png', bytes: pngOf('seis') }]);
  await reread.delete(N);
  check('3 cerrar la nota borra tambien lo que se guardaba para deshacer', (await imagesOnDisk('almacen')).length === 0 && (await filesOnDisk('almacen')).length === 0);
  await reread.flush();
  check('3 y el archivo queda como siempre', same(Object.keys(JSON.parse(await readFile(path.join(root, 'almacen', 'notes.json'), 'utf8'))).sort(), ['closedIds', 'notes', 'version']));
}

// Una version que queda aparte tambien es algo que ninguna ventana pidio.
{
  const store = await storeAt('aparte');
  let told = 0;
  store.onReplaced(() => (told += 1));
  const entry = { text: 't', createdAt: 1, updatedAt: 1, images: [], files: [] };
  await store.importNotes([{ ...entry, noteId: 'normal' }]);
  check('3 importar no avisa a todas por aca: lo hace quien lo pidio', told === 0);
  await store.importNotes([{ ...entry, noteId: 'aparte', clash: { host: 'LAPTOP' } }]);
  check('3 una version que queda aparte si, y lleva su marca', told === 1 && same(store.get('aparte').clash, { host: 'LAPTOP' }));
  await store.flush();
  check('3 la marca dura despues de reiniciar', same((await storeAt('aparte')).get('aparte').clash, { host: 'LAPTOP' }));
}

// Lo tecleado sobre un texto que ya no es.
{
  const N = 'nota-3b';
  const store = await storeAt('teclas');
  const reset = async (text, arrives) => {
    if (store.get(N) !== null) await store.delete(N);
    for (const note of store.list()) await store.delete(note.noteId);
    store.create(N, 10);
    store.update(N, text, 20);
    if (arrives !== undefined) await store.replace(N, { text, updatedAt: 20 }, { text: arrives, images: [], files: [], updatedAt: 30 }, { host: 'LAPTOP' });
    return store.list().find((note) => note.noteId === N).rev ?? 0;
  };
  await reset('a\nb\nc');
  check('3b sin ningun reemplazo, lo tecleado se toma tal cual', store.updateFrom(N, 'a\nb\nc\nd', 0, 40) === 'changed' && store.get(N).text === 'a\nb\nc\nd' && store.updateFrom(N, 'a\nb\nc\nd', 0, 41) === 'unchanged');
  const rev = await reset('a\nb\nc', 'b\nc');
  check('3b (control) el reemplazo tiene su rev', rev > 0);
  check('3b lo tecleado encima de lo que llego se toma tal cual', store.updateFrom(N, 'b\nc\nd', rev, 40) === 'changed' && store.get(N).text === 'b\nc\nd');
  await reset('a\nb\nc', 'b\nc');
  check('3b lo tecleado encima del texto de antes se junta con lo que llego', store.updateFrom(N, 'a\nb\nc\nd', 0, 40) === 'merged' && store.get(N).text === 'b\nc\nd' && store.list().length === 1, show(store.list()));
  await reset('a\nb\nc', 'b\nc');
  check('3b el texto de antes sin ninguna tecla encima no pisa lo que llego', store.updateFrom(N, 'a\nb\nc', 0, 40) === 'merged' && store.get(N).text === 'b\nc');
  await reset('a\nb\nc', 'a\nLLEGO\nc');
  check('3b si chocan queda lo tecleado, y lo que llego va a una nota aparte que dice de donde',
    store.updateFrom(N, 'a\nTECLEADO\nc', 0, 40) === 'merged' && store.get(N).text === 'a\nTECLEADO\nc' && store.list().length === 2 &&
    store.list()[1].text === 'a\nLLEGO\nc' && same(store.list()[1].clash, { host: 'LAPTOP' }), show(store.list()));
  store.update(store.list()[1].noteId, 'a\nLLEGO\nc\nya la vi', 50);
  check('3b editar la nota aparte le quita la marca', store.list()[1].clash === undefined);
  await reset('a\nb\nc', 'b\nc');
  check('3b una pagina de antes, que no manda rev, se toma como siempre', store.updateFrom(N, 'a\nb\nc\nd', undefined, 40) === 'changed' && store.get(N).text === 'a\nb\nc\nd');
  await reset('a', 'b');
  await store.replace(N, { text: 'b', updatedAt: 30 }, { text: 'c', images: [], files: [], updatedAt: 35 }, { host: 'LAPTOP' });
  check('3b ni el texto de antes, aunque venga de una pagina mas atrasada', store.updateFrom(N, 'b', 0, 40) === 'merged' && store.get(N).text === 'c' && store.list().length === 1, show(store.list()));
  await reset('a\nb\nc', 'b\nc');
  await store.replace(N, { text: 'b\nc', updatedAt: 30 }, { text: 'c', images: [], files: [], updatedAt: 35 }, { host: 'LAPTOP' });
  check('3b tecleado sobre un texto de hace dos reemplazos: no se sabe que cambio, quedan los dos',
    store.updateFrom(N, 'a\nb\nc\nd', 0, 40) === 'merged' && store.get(N).text === 'a\nb\nc\nd' && store.list().some((note) => note.text === 'c'), show(store.list()));
}

// Las escrituras van en fila, y una que falla queda por escribir.
{
  const store = await storeAt('fila');
  store.create('n1', 1);
  store.update('n1', 'uno', 2);
  const results = await Promise.all([store.flush(), store.flush(), store.flush()]);
  check('3c varias escrituras a la vez salen bien', results.every(Boolean) && JSON.parse(await readFile(path.join(root, 'fila', 'notes.json'), 'utf8')).notes[0].text === 'uno');
  // El destino es una carpeta: el rename no puede.
  const stuckDir = path.join(root, 'trabado');
  await mkdir(path.join(stuckDir, 'notes.json', 'adentro'), { recursive: true });
  const stuck = new NotesStore(path.join(stuckDir, 'notes.json'), path.join(stuckDir, 'img'));
  await stuck.load();
  const warn = console.warn;
  console.warn = () => undefined;
  stuck.create('n1', 1);
  const first = await stuck.flush();
  await rm(path.join(stuckDir, 'notes.json'), { recursive: true, force: true });
  const second = await stuck.flush();
  console.warn = warn;
  check('3c si el disco no la toma, lo dice y la siguiente la escribe', first === false && second === true && (await exists(path.join(stuckDir, 'notes.json'))));
}

// ---------------------------------------------------------------------------
// 4. La lista que publica cada PC
// ---------------------------------------------------------------------------

{
  const dir = path.join(root, 'lista');
  const id = vaultPaths.notesSourceIdFor('PC-A', path.join(root, 'lista-a'), process.platform);
  const store = await storeAt('lista-a');
  store.create('n1', 1);
  store.update('n1', 'queda', 2);
  store.create('n2', 1);
  await store.delete('n2');
  const copied = await notesCopy.copyNotes(dir, { sourceId: id, host: 'PC-A', source: store });
  const list = JSON.parse(await readFile(vaultPaths.notesCopyFile(dir, id), 'utf8'));
  check('4 la lista lleva los ids de las cerradas, y solo los ids', copied.written && same(list.closed, ['n2']) && list.notes.length === 1 && copied.notes.length === 1, show(list));
  const again = await notesCopy.copyNotes(dir, { sourceId: id, host: 'PC-A', source: store });
  check('4 sin cambios no se reescribe, y dice igual lo publicado', !again.written && same(again.notes, copied.notes));
  store.create('n3', 1);
  await store.delete('n3');
  check('4 una cerrada de mas tambien se publica, aunque las notas sean las mismas', (await notesCopy.copyNotes(dir, { sourceId: id, host: 'PC-A', source: store })).written && same(notesCopy.parseNotesCopy(await readFile(vaultPaths.notesCopyFile(dir, id), 'utf8'), id).closed, ['n2', 'n3']));
  await store.delete('n1');
  check('4 cerrar la ultima tambien se publica', (await notesCopy.copyNotes(dir, { sourceId: id, host: 'PC-A', source: store })).written && same(notesCopy.parseNotesCopy(await readFile(vaultPaths.notesCopyFile(dir, id), 'utf8'), id).closed, ['n2', 'n3', 'n1']));
  const onlyClosed = path.join(root, 'lista-solo-cerradas');
  check('4 sin notas pero con una cerrada hay algo que decir', (await notesCopy.copyNotes(onlyClosed, { sourceId: id, host: 'PC-A', source: store })).written);
  const parse = (value) => notesCopy.parseNotesCopy(JSON.stringify(value), id);
  check('4 una lista de una version anterior se lee sin cerradas', same(parse({ format: 1, host: 'x', copiedAt: 1, notes: [] }).closed, []));
  check('4 unas cerradas manipuladas no entran', same(parse({ format: 1, host: 'x', copiedAt: 1, notes: [], closed: ['buena', '../mala', 5, null] }).closed, ['buena']) && same(parse({ format: 1, host: 'x', copiedAt: 1, notes: [], closed: 'todas' }).closed, []));
  const withVersion = (versionValue) => parse({ format: 1, host: 'x', copiedAt: 1, notes: [{ noteId: 'n', text: 't', images: [], files: [], createdAt: 1, updatedAt: 1, version: versionValue }] }).notes[0];
  const PC = 'PC-a1b2c3d4';
  check('4 las ediciones de una nota pasan, y unas manipuladas se descartan sin llevarse la nota',
    same(withVersion({ [PC]: 3 }).version, { [PC]: 3 }) && [{ '../x': 1 }, { [PC]: 0 }, { [PC]: -1 }, { [PC]: 1.5 }, { [PC]: 'x' }, [], 'x', null, {}].every((bad) => withVersion(bad)?.text === 't' && withVersion(bad).version === undefined) &&
    withVersion(Object.fromEntries(Array.from({ length: notesCopy.NOTES_COPY_MAX_VECTOR + 1 }, (_, index) => [`PC${index}-a1b2c3d4`, 1]))).version === undefined);
  {
    const stampDir = path.join(root, 'lista-sellada');
    const sealed = await storeAt('lista-sellada');
    sealed.create('n1', 1);
    sealed.update('n1', 'uno', 2);
    const calls = [];
    const stamper = {
      stamp: (sourceId, note, published) => (calls.push([sourceId === id, note.noteId, published?.version ?? null]), { [sourceId]: calls.length }),
      save: async () => {
        calls.push(['save', await exists(vaultPaths.notesCopyFile(stampDir, id))]);
      },
    };
    const input = { sourceId: id, host: 'PC-A', source: sealed, stamper };
    const first = await notesCopy.copyNotes(stampDir, input);
    const listed = JSON.parse(await readFile(vaultPaths.notesCopyFile(stampDir, id), 'utf8'));
    check('4 cada nota va con sus ediciones, y lo que se sabe se guarda antes de escribir la lista',
      same(calls, [[true, 'n1', null], ['save', false]]) && same(listed.notes[0].version, { [id]: 1 }) && same(first.notes[0].version, { [id]: 1 }), show({ calls, listed }));
    sealed.update('n1', 'dos', 3);
    await notesCopy.copyNotes(stampDir, input);
    check('4 y se le pasa lo publicado antes', same(calls[2], [true, 'n1', { [id]: 1 }]));
    sealed.update('n1', 'tres', 4);
    const broken = await notesCopy.copyNotes(stampDir, { ...input, stamper: { ...stamper, save: async () => { throw new Error('lleno'); } } }).then(() => false, () => true);
    check('4 si no se pudo guardar, la lista no se escribe', broken && JSON.parse(await readFile(vaultPaths.notesCopyFile(stampDir, id), 'utf8')).notes[0].text === 'dos');
  }
  check('4 y tienen tope', parse({ format: 1, host: 'x', copiedAt: 1, notes: [], closed: Array.from({ length: 1500 }, (_, index) => `c${index}`) }).closed.length === notesCopy.NOTES_COPY_MAX_CLOSED);
}

// ---------------------------------------------------------------------------
// 5. Dos PCs con el mismo respaldo, nunca las dos abiertas
// ---------------------------------------------------------------------------

const clock = { now: 1_700_000_000_000 };
const minutes = (count) => {
  clock.now += count * 60_000;
};

function fakeTimers() {
  const handles = [];
  return {
    set: (run, ms) => {
      const handle = { run, ms, cleared: false, fired: false };
      handles.push(handle);
      return handle;
    },
    clear: (handle) => {
      if (handle) handle.cleared = true;
    },
    active: () => handles.filter((handle) => !handle.cleared && !handle.fired),
    fire: (handle) => {
      handle.fired = true;
      handle.run();
    },
  };
}
function fakeIndex() {
  const index = new EventEmitter();
  index.getStatus = () => ({ state: 'ready', scannedFiles: 0, totalFiles: 0 });
  index.nativeSessions = () => [];
  index.getProjects = () => [];
  return index;
}
const warnings = [];

/** Abre la app en una PC: su almacen, su carpeta de configuracion y el respaldo compartido. */
async function openPc(world, name, options = {}) {
  const config = path.join(root, world, name);
  await mkdir(config, { recursive: true });
  const store = new NotesStore(path.join(config, 'notes.json'), path.join(config, 'notes-images'));
  await store.load();
  const dir = path.join(root, world, 'respaldo');
  const vault = { enabled: true, dir, notes: true, toolResultMaxChars: 64_000, ...options.vault };
  const settings = {
    get: () => ({ version: 1, vault }),
    update: async (patch) => {
      Object.assign(vault, patch.vault ?? {});
    },
  };
  const catalog = new VaultCatalog();
  await catalog.load(dir);
  const timers = fakeTimers();
  const service = new VaultService({
    agents: { adapter: () => ({ history: {} }), get: () => null, protectedDirs: () => [] },
    index: fakeIndex(), archived: { has: () => false }, settings, catalog, platform: process.platform, homeDir: home,
    reveal: () => undefined, log: { warn: (...parts) => warnings.push(parts.join(' ')) }, timers, now: () => clock.now,
    ...(options.writeDeps !== undefined ? { writeDeps: options.writeDeps } : {}),
  });
  service.start();
  service.attachNotes(store, { host: name, configDir: config });
  const sourceId = vaultPaths.notesSourceIdFor(name, config, process.platform);
  const pc = {
    name, config, store, service, settings, timers, dir, sourceId,
    /** Publica lo suyo, mira lo de las otras y deja todo quieto. */
    settle: async () => {
      for (let round = 0; round < 3; round += 1) {
        await service.writer.publishNotes({ ignoreCalm: true });
        await service.reload();
      }
    },
    text: (noteId) => store.get(noteId)?.text,
    edit: (noteId, text) => store.update(noteId, text, clock.now),
    listed: async () => JSON.parse(await readFile(vaultPaths.notesCopyFile(dir, sourceId), 'utf8')),
    /** Cierra la app como el servidor: lo pendiente sale sin esperar ninguna calma. */
    close: async () => {
      await service.close({ live: [], exited: Promise.resolve(), until: clock.now + 60_000 });
      await store.flush();
    },
    /** La app se muere: nada sale ni se guarda despues. */
    crash: async () => {
      service.dispose();
      await store.flush();
    },
  };
  if (options.settle !== false) await pc.settle();
  return pc;
}
const run = async (world, name, work, options) => {
  const pc = await openPc(world, name, options);
  try {
    return await work(pc);
  } finally {
    await pc.close();
  }
};
const DESK = 'ESCRITORIO';
const LAPTOP = 'Laptop';
/** Una nota creada en la escritorio e importada en la laptop. */
async function sharedNote(world, noteId, text, work = async () => undefined) {
  await run(world, DESK, async (pc) => {
    pc.store.create(noteId, clock.now);
    pc.edit(noteId, text);
    await work(pc);
  });
  minutes(5);
  await run(world, LAPTOP, async (pc) => {
    const source = pc.service.status().notesElsewhere.find((entry) => entry.host === DESK);
    await pc.service.importNotes(source.sourceId);
  });
  minutes(5);
}
const textIn = (world, name, noteId) => run(world, name, async (pc) => pc.text(noteId));

// 5a. Lo del usuario: importa, edita en la laptop, la cierra enseguida y abre la escritorio.
{
  const N = 'compras';
  await sharedNote('a', N, 'Compras\nComprar pan');
  const laptop = await openPc('a', LAPTOP);
  check('5a (control) la laptop tiene la nota importada', laptop.text(N) === 'Compras\nComprar pan');
  laptop.edit(N, 'Compras');
  check('5a (control) recien editada, todavia no se publico', (await laptop.listed()).notes.find((note) => note.noteId === N).text !== 'Compras');
  await laptop.close();
  check('5a al cerrar enseguida sale lo ultimo', (await laptop.listed()).notes.find((note) => note.noteId === N).text === 'Compras');
  minutes(600);
  await run('a', DESK, async (pc) => {
    check('5a al abrir la escritorio, la nota dice lo que se edito en la laptop', pc.text(N) === 'Compras', show(pc.text(N)));
    const note = pc.store.list().find((entry) => entry.noteId === N);
    check('5a y dice de donde llego', same(note.from, { host: LAPTOP }), show(note));
  });
  minutes(5);
  minutes(5);
  await run('a', LAPTOP, async (pc) => pc.edit(N, 'Compras\ny algo mas'));
  minutes(5);
  const onOpen = await openPc('a', DESK, { settle: false });
  check('5a al abrir llega solo, sin esperar ninguna vuelta', await waitFor(() => onOpen.text(N) === 'Compras\ny algo mas'));
  onOpen.edit(N, 'Compras');
  await onOpen.close();
  minutes(5);
  // Ida y vuelta: ahora al reves, varias veces.
  await run('a', DESK, async (pc) => pc.edit(N, 'Compras\nNuevo punto'));
  minutes(5);
  check('5a y de vuelta: lo editado en la escritorio llega a la laptop', (await textIn('a', LAPTOP, N)) === 'Compras\nNuevo punto');
  minutes(5);
  await run('a', LAPTOP, async (pc) => pc.edit(N, 'Compras\nNuevo punto\nOtro'));
  minutes(5);
  check('5a y otra vez', (await textIn('a', DESK, N)) === 'Compras\nNuevo punto\nOtro');
  // Con todo igual no se mueve nada.
  const stamps = [];
  for (const name of [DESK, LAPTOP, DESK, LAPTOP]) {
    minutes(5);
    await run('a', name, async (pc) => {
      stamps.push(`${(await pc.listed()).copiedAt}`);
      check(`5a con todo igual, abrir ${name} no cambia la nota ni su fecha`, pc.text(N) === 'Compras\nNuevo punto\nOtro');
    });
  }
  check('5a ni se vuelve a escribir ninguna lista', stamps[0] === stamps[2] && stamps[1] === stamps[3], show(stamps));
}

// 5b. La primera vez: las notas que ya estaban en las dos antes de esta version.
{
  const write = async (name, notes) => {
    const config = path.join(root, 'b', name);
    await mkdir(config, { recursive: true });
    await writeFile(path.join(config, 'notes.json'), JSON.stringify({ version: 1, notes: notes.map(([noteId, text, updatedAt]) => ({ noteId, text, images: [], createdAt: 1, updatedAt })), closedIds: [] }));
  };
  await write(DESK, [['igual', 'x', 100], ['nueva-en-desk', 'desk nueva', 900], ['nueva-en-laptop', 'desk vieja', 100]]);
  await write(LAPTOP, [['igual', 'x', 50], ['nueva-en-desk', 'laptop vieja', 100], ['nueva-en-laptop', 'laptop nueva', 900]]);
  await run('b', DESK, async () => undefined);
  await run('b', LAPTOP, async (pc) => {
    check('5b la primera vez gana la mas nueva: la laptop toma la de la escritorio y conserva la suya',
      pc.text('nueva-en-desk') === 'desk nueva' && pc.text('nueva-en-laptop') === 'laptop nueva' && pc.text('igual') === 'x', show(pc.store.list()));
    check('5b y se puede deshacer', pc.store.list().find((note) => note.noteId === 'nueva-en-desk').from?.host === DESK);
  });
  await run('b', DESK, async (pc) => {
    check('5b y la escritorio toma la de la laptop', pc.text('nueva-en-laptop') === 'laptop nueva' && pc.text('nueva-en-desk') === 'desk nueva');
  });
  minutes(5);
  await run('b', DESK, async (pc) => pc.edit('igual', 'x editada'));
  check('5b desde ahi lo editado viaja', (await textIn('b', LAPTOP, 'igual')) === 'x editada');
  minutes(5);
  await run('b', LAPTOP, async (pc) => {
    pc.edit('nueva-en-desk', 'desk nueva\ny la laptop');
    pc.edit('nueva-en-laptop', 'laptop nueva, editada');
  });
  minutes(5);
  await run('b', DESK, async (pc) => check('5b tambien en las que difirieron la primera vez', pc.text('nueva-en-desk') === 'desk nueva\ny la laptop' && pc.text('nueva-en-laptop') === 'laptop nueva, editada'));
}

// 5c. Cambiaron las dos sin verse: la laptop se apago sin que nada saliera.
{
  const N = 'las-dos';
  await sharedNote('c', N, 'uno\ndos\ntres');
  const laptop = await openPc('c', LAPTOP);
  laptop.edit(N, 'uno\ndos\ntres\ndesde la laptop');
  await laptop.crash();
  minutes(5);
  await run('c', DESK, async (pc) => pc.edit(N, 'desde la escritorio\nuno\ndos\ntres'));
  minutes(5);
  const joined = 'desde la escritorio\nuno\ndos\ntres\ndesde la laptop';
  check('5c la laptop junta las dos', (await textIn('c', LAPTOP, N)) === joined, show(await textIn('c', LAPTOP, N)));
  check('5c y la escritorio queda igual', (await textIn('c', DESK, N)) === joined);
  check('5c sin notas de mas', (await run('c', DESK, async (pc) => pc.store.list().length)) === 1 && (await run('c', LAPTOP, async (pc) => pc.store.list().length)) === 1);
}

// 5d. Chocan: las dos cambiaron la misma linea.
for (const newer of [DESK, LAPTOP]) {
  const world = `d-${newer}`;
  const N = 'choque';
  await sharedNote(world, N, 'titulo\nigual');
  const laptop = await openPc(world, LAPTOP);
  if (newer === LAPTOP) minutes(30);
  laptop.edit(N, 'titulo\nde la laptop');
  await laptop.crash();
  if (newer === LAPTOP) clock.now -= 20 * 60_000;
  else minutes(5);
  await run(world, DESK, async (pc) => pc.edit(N, 'titulo\nde la escritorio'));
  minutes(60);
  const winner = newer === DESK ? 'titulo\nde la escritorio' : 'titulo\nde la laptop';
  const loser = newer === DESK ? 'titulo\nde la laptop' : 'titulo\nde la escritorio';
  await run(world, LAPTOP, async (pc) => {
    const apart = pc.store.list().find((note) => note.noteId !== N);
    check(`5d (${newer} mas nueva) en la laptop queda la mas nueva y la otra va a una nota aparte`,
      pc.text(N) === winner && pc.store.list().length === 2 && apart?.text === loser, show(pc.store.list()));
    check(`5d (${newer} mas nueva) que dice de que PC era`, apart?.clash?.host === (newer === DESK ? LAPTOP : DESK), show(apart?.clash));
  });
  await run(world, DESK, async (pc) => {
    check(`5d (${newer} mas nueva) la escritorio queda con lo mismo en la nota`, pc.text(N) === winner, show(pc.store.list()));
    const apart = pc.store.list().filter((note) => note.noteId !== N);
    const offered = pc.service.status().notesElsewhere.find((entry) => entry.host === LAPTOP)?.count ?? 0;
    check(`5d (${newer} mas nueva) y la otra version esta o se ofrece, una sola vez`, apart.length + offered === 1, show({ apart, offered }));
  });
  for (const name of [LAPTOP, DESK, LAPTOP]) {
    minutes(5);
    await run(world, name, async (pc) => check(`5d (${newer} mas nueva) abrir ${name} otra vez no hace otra nota`, pc.store.list().length <= 2 && pc.text(N) === winner));
  }
}

// 5e. Imagenes y archivos.
{
  const N = 'adjuntos';
  await sharedNote('e', N, 'con adjuntos', async (pc) => {
    await pc.store.addImage(N, 'image/png', PNG.toString('base64'), clock.now);
    await pc.store.addFile(N, 'informe.pdf', Buffer.from('%PDF-1').toString('base64'), clock.now);
  });
  const laptopBefore = await run('e', LAPTOP, async (pc) => pc.store.get(N));
  check('5e (control) la laptop tiene la imagen y el archivo', laptopBefore.images.length === 1 && laptopBefore.files.length === 1);
  await run('e', LAPTOP, async (pc) => {
    await pc.store.addImage(N, 'image/png', pngOf('segunda').toString('base64'), clock.now);
    await pc.store.removeFile(N, pc.store.get(N).files[0].fileId, clock.now);
  });
  minutes(5);
  await run('e', DESK, async (pc) => {
    const note = pc.store.get(N);
    const second = await pc.store.readImage(note.images[1]?.imageId ?? '');
    check('5e la imagen agregada llega y el archivo quitado se va', note.images.length === 2 && note.files.length === 0 && second !== null && Buffer.from(second.data, 'base64').equals(pngOf('segunda')), show(note));
    check('5e la que ya estaba no se copia otra vez: conserva su id', (await readdir(path.join(pc.config, 'notes-images'))).filter((entry) => entry.endsWith('.png')).length === 2);
  });
  check('5e y deshacer devuelve el archivo quitado', await run('e', DESK, async (pc) => (await pc.store.undo(N, clock.now)) && pc.store.get(N).files.length === 1 && pc.store.get(N).images.length === 1));
  minutes(5);
  await run('e', LAPTOP, async (pc) => {
    check('5e deshacer es una edicion mas: viaja a la otra', pc.store.get(N).files.length === 1 && pc.store.get(N).images.length === 1 && pc.store.get(N).files[0].name === 'informe.pdf', show(pc.store.get(N)));
  });
}

// 5f. Una imagen que todavia no llego.
{
  const N = 'a-medias';
  await sharedNote('f', N, 'antes');
  const bytes = pngOf('tarda');
  await run('f', LAPTOP, async (pc) => {
    await pc.store.addImage(N, 'image/png', bytes.toString('base64'), clock.now);
    pc.edit(N, 'con imagen');
  });
  minutes(5);
  const asset = vaultPaths.notesAssetFile(path.join(root, 'f', 'respaldo'), assetOf(bytes));
  const content = await readFile(asset);
  await rm(asset);
  check('5f con una imagen por llegar, la nota espera entera', (await textIn('f', DESK, N)) === 'antes');
  await writeFile(asset, content.subarray(0, 20));
  check('5f y con una a medias tambien', (await textIn('f', DESK, N)) === 'antes');
  await writeFile(asset, content);
  await run('f', DESK, async (pc) => check('5f cuando llega, se pone al dia', pc.text(N) === 'con imagen' && pc.store.get(N).images.length === 1));
}

// 5g. Mientras se escribe, no.
{
  const N = 'escribiendo';
  await sharedNote('g', N, 'uno\ndos');
  const laptopList = path.join(root, 'g', 'respaldo', 'notes', vaultPaths.notesSourceIdFor(LAPTOP, path.join(root, 'g', LAPTOP), process.platform), 'notes.json');
  const old = await readFile(laptopList, 'utf8');
  await run('g', LAPTOP, async (pc) => pc.edit(N, 'uno\ndos\nde la laptop'));
  minutes(5);
  const arrived = await readFile(laptopList, 'utf8');
  // El sincronizador todavia no trajo la lista nueva cuando el usuario empieza a escribir.
  await writeFile(laptopList, old);
  await run('g', DESK, async (pc) => {
    pc.edit(N, 'cero\nuno\ndos');
    await pc.settle();
    await writeFile(laptopList, arrived);
    clock.now += 10_000;
    await pc.settle();
    check('5g lo que llega mientras se escribe la nota espera', pc.text(N) === 'cero\nuno\ndos', show(pc.text(N)));
    clock.now += sync.EDIT_HOLD_MS;
    await pc.settle();
    check('5g y cuando se deja quieta, se junta', pc.text(N) === 'cero\nuno\ndos\nde la laptop', show(pc.text(N)));
  });
}

// 5h. Cerrar no viaja: se avisa.
{
  await sharedNote('h', 'cerrada', 'una que se cierra');
  await run('h', DESK, async (pc) => {
    pc.store.create('otra', clock.now);
    pc.edit('otra', 'otra');
  });
  await run('h', LAPTOP, async (pc) => {
    await pc.service.importNotes(pc.service.status().notesElsewhere[0].sourceId);
    await pc.store.delete('cerrada');
    await pc.store.delete('otra');
  });
  minutes(5);
  await run('h', DESK, async (pc) => {
    const status = pc.service.status();
    check('5h una nota cerrada en la otra PC sigue aca, y se avisa',
      pc.text('cerrada') === 'una que se cierra' && same([...status.notesClosedElsewhere].sort((a, b) => a.noteId.localeCompare(b.noteId)), [{ noteId: 'cerrada', host: LAPTOP }, { noteId: 'otra', host: LAPTOP }]), show(status.notesClosedElsewhere));
    check('5h el aviso pasa el parser de la web', same(shared.parseVaultStatus(JSON.parse(JSON.stringify(status)))?.notesClosedElsewhere, status.notesClosedElsewhere));
    await pc.service.keepNote('otra');
    check('5h conservar queda anotado en el momento', JSON.parse(await readFile(path.join(pc.config, 'notes-sync.json'), 'utf8')).kept.includes('otra'));
    check('5h conservar la saca del aviso', same(pc.service.status().notesClosedElsewhere, [{ noteId: 'cerrada', host: LAPTOP }]));
    await pc.store.delete('cerrada');
    check('5h y cerrarla aca tambien', same(pc.service.status().notesClosedElsewhere, []));
    await pc.service.keepNote('no-existe');
  });
  minutes(5);
  await run('h', DESK, async (pc) => check('5h conservar dura despues de reiniciar', same(pc.service.status().notesClosedElsewhere, []) && pc.text('otra') === 'otra'));
  await run('h', DESK, async (pc) => {
    await pc.service.reload();
    check('5h lo que se sabia de una cerrada se olvida', !('cerrada' in JSON.parse(await readFile(path.join(pc.config, 'notes-sync.json'), 'utf8')).notes));
  });
  await run('h', LAPTOP, async (pc) => check('5h y a la laptop no le vuelven las que cerro', pc.store.list().length === 0 && same(pc.service.status().notesElsewhere, [])));
  // Con una edicion posterior al cierre de la otra, la de aca no se pierde ni vuelve alla.
  await run('h', DESK, async (pc) => pc.edit('otra', 'otra, editada despues'));
  await run('h', LAPTOP, async (pc) => check('5h ni con una edicion posterior', pc.store.list().length === 0));
}

// 5i. La casilla y el respaldo apagado.
{
  const N = 'casilla';
  await sharedNote('i', N, 'antes');
  await run('i', LAPTOP, async (pc) => pc.edit(N, 'despues'));
  minutes(5);
  await run('i', DESK, async (pc) => {
    check('5i con la casilla desmarcada no llega ni sale nada', pc.text(N) === 'antes');
    pc.edit(N, 'editada sin la casilla');
  }, { vault: { notes: false } });
  check('5i ni al cerrar', JSON.parse(await readFile(vaultPaths.notesCopyFile(path.join(root, 'i', 'respaldo'), vaultPaths.notesSourceIdFor(DESK, path.join(root, 'i', DESK), process.platform)), 'utf8')).notes[0].text === 'antes');
  await run('i', DESK, async (pc) => {
    check('5i con el respaldo apagado tampoco, y no se avisa nada', pc.text(N) === 'editada sin la casilla' && same(pc.service.status().notesClosedElsewhere, []));
  }, { vault: { enabled: false } });
  check('5i ni al cerrar', JSON.parse(await readFile(vaultPaths.notesCopyFile(path.join(root, 'i', 'respaldo'), vaultPaths.notesSourceIdFor(DESK, path.join(root, 'i', DESK), process.platform)), 'utf8')).notes[0].text === 'antes');
  await run('i', DESK, async (pc) => {
    // Desmarcada con la app abierta: lo publicado antes no alcanza para que siga entrando.
    await pc.service.writer.publishNotes({ ignoreCalm: true });
    pc.settings.get().vault.notes = false;
    const peerList = vaultPaths.notesCopyFile(pc.dir, vaultPaths.notesSourceIdFor(LAPTOP, path.join(root, 'i', LAPTOP), process.platform));
    const list = JSON.parse(await readFile(peerList, 'utf8'));
    const kept = JSON.stringify(list);
    const own = pc.text(N);
    list.notes[0].text = 'llego con la casilla desmarcada';
    list.notes[0].updatedAt = clock.now + 1;
    for (const key of Object.keys(list.notes[0].version)) list.notes[0].version[key] += 50;
    await writeFile(peerList, JSON.stringify(list));
    await pc.service.reload();
    check('5i desmarcarla con la app abierta tambien frena lo que llega', pc.text(N) === own, show(pc.text(N)));
    await writeFile(peerList, kept);
  });
}

// 5j. El corte en el medio: la nota en disco antes que lo anotado.
{
  const N = 'corte';
  await sharedNote('j', N, 'v0');
  await run('j', LAPTOP, async (pc) => pc.edit(N, 'v1'));
  minutes(5);
  const basesFile = path.join(root, 'j', DESK, 'notes-sync.json');
  const before = await readFile(basesFile, 'utf8');
  const desk = await openPc('j', DESK);
  check('5j (control) la escritorio tomo v1', desk.text(N) === 'v1');
  const onDisk = JSON.parse(await readFile(path.join(desk.config, 'notes.json'), 'utf8')).notes[0].text;
  check('5j cuando lo anotado dice v1, la nota de disco ya es v1', onDisk === 'v1' && JSON.stringify(JSON.parse(await readFile(basesFile, 'utf8'))).includes('v1') && !before.includes('v1'));
  await desk.crash();
  // Se corto entre la nota y lo anotado: lo viejo no confunde.
  await writeFile(basesFile, before);
  await run('j', DESK, async (pc) => check('5j con lo anotado viejo y la nota nueva no se pierde nada', pc.text(N) === 'v1'));
  check('5j ni en la laptop', (await textIn('j', LAPTOP, N)) === 'v1');
  // Y al reves, un notes.json repuesto a mano: no se toma por una edicion.
  const notesFile = path.join(root, 'j', DESK, 'notes.json');
  const state = JSON.parse(await readFile(notesFile, 'utf8'));
  state.notes[0].text = 'v0';
  state.notes[0].updatedAt = 5;
  await writeFile(notesFile, JSON.stringify(state));
  await run('j', LAPTOP, async (pc) => pc.edit(N, 'v2'));
  await run('j', DESK, async (pc) => check('5j un notes.json viejo repuesto a mano no pisa a la otra PC: toma lo nuevo de alla', pc.text(N) === 'v2', show(pc.text(N))));
  check('5j y la laptop sigue con lo suyo', (await textIn('j', LAPTOP, N)) === 'v2');
}

// 5k. El almacen que no puede escribir no anota nada.
{
  const N = 'disco';
  await sharedNote('k', N, 'v0');
  await run('k', LAPTOP, async (pc) => pc.edit(N, 'v1'));
  minutes(5);
  const desk = await openPc('k', DESK, { vault: { notes: false } });
  desk.settings.get().vault.notes = true;
  desk.store.flush = async () => false;
  await desk.settle();
  const bases = JSON.parse(await readFile(path.join(desk.config, 'notes-sync.json'), 'utf8'));
  check('5k sin poder guardar las notas, no se toma nada ni se anota', desk.text(N) === 'v0' && !JSON.stringify(bases).includes('v1'), show(bases));
  desk.service.dispose();
}

// 5n. Se pierde lo anotado: lo publicado dice que ediciones incluye cada nota.
{
  const N = 'perdido';
  await sharedNote('n', N, 'uno');
  await run('n', LAPTOP, async (pc) => pc.edit(N, 'uno\ndos'));
  minutes(5);
  await run('n', DESK, async (pc) => pc.edit(N, 'uno\ndos\ntres'));
  await rm(path.join(root, 'n', DESK, 'notes-sync.json'));
  minutes(5);
  await run('n', DESK, async (pc) => pc.edit(N, 'uno\ndos\ntres\ncuatro'));
  minutes(5);
  check('5n sin el archivo, lo que se edita despues viaja igual', (await textIn('n', LAPTOP, N)) === 'uno\ndos\ntres\ncuatro');
  await rm(path.join(root, 'n', LAPTOP, 'notes-sync.json'));
  check('5n y perderlo no cambia ninguna nota', (await textIn('n', LAPTOP, N)) === 'uno\ndos\ntres\ncuatro' && (await textIn('n', DESK, N)) === 'uno\ndos\ntres\ncuatro');
}

// 5o. El sincronizador devuelve una lista atrasada.
{
  const N = 'atrasada';
  await sharedNote('o', N, 'uno');
  const list = vaultPaths.notesCopyFile(path.join(root, 'o', 'respaldo'), vaultPaths.notesSourceIdFor(LAPTOP, path.join(root, 'o', LAPTOP), process.platform));
  await run('o', LAPTOP, async (pc) => pc.edit(N, 'uno\ndos'));
  const older = await readFile(list, 'utf8');
  minutes(5);
  await run('o', LAPTOP, async (pc) => pc.edit(N, 'uno\ndos\ntres'));
  minutes(5);
  check('5o (control) la escritorio tiene lo ultimo', (await textIn('o', DESK, N)) === 'uno\ndos\ntres');
  await writeFile(list, older);
  check('5o una lista atrasada no pisa lo mas nuevo', (await textIn('o', DESK, N)) === 'uno\ndos\ntres');
  await run('o', DESK, async (pc) => pc.edit(N, 'uno\ndos\ntres\ncuatro'));
  check('5o ni despues de editar', (await textIn('o', DESK, N)) === 'uno\ndos\ntres\ncuatro');
}

// 5p. Una nota muy editada en una PC mientras la otra tenia lo suyo sin llegar: la version en comun no se olvida.
{
  const N = 'muy-editada';
  await sharedNote('p5', N, 'uno\ndos\ntres');
  const list = vaultPaths.notesCopyFile(path.join(root, 'p5', 'respaldo'), vaultPaths.notesSourceIdFor(LAPTOP, path.join(root, 'p5', LAPTOP), process.platform));
  const before = await readFile(list, 'utf8');
  await run('p5', LAPTOP, async (pc) => pc.edit(N, 'uno\ndos\ntres\nde la laptop'));
  const after = await readFile(list, 'utf8');
  await writeFile(list, before);
  minutes(5);
  const many = sync.MAX_VERSIONS + 10;
  await run('p5', DESK, async (pc) => {
    for (let index = 0; index < many; index += 1) {
      minutes(1);
      pc.edit(N, `borrador ${index}\nuno\ndos\ntres`);
      await pc.service.writer.publishNotes({ ignoreCalm: true });
    }
    check('5p (control) la version en comun ya no esta entre las guardadas', !JSON.parse(await readFile(path.join(pc.config, 'notes-sync.json'), 'utf8')).notes[N].some((entry) => entry.text === 'uno\ndos\ntres'));
  });
  await writeFile(list, after);
  minutes(5);
  await run('p5', DESK, async (pc) => check('5p igual se juntan, sin una nota aparte', pc.text(N) === `borrador ${many - 1}\nuno\ndos\ntres\nde la laptop` && pc.store.list().length === 1, show(pc.store.list().map((note) => note.text))));
  minutes(5);
  check('5p y la laptop queda igual', (await textIn('p5', LAPTOP, N)) === `borrador ${many - 1}\nuno\ndos\ntres\nde la laptop`);
  // La otra se quedo con una del medio: tambien se recuerda.
  const at = await readFile(list, 'utf8');
  await run('p5', LAPTOP, async (pc) => pc.edit(N, `${pc.text(N)}\ny otra vez`));
  const later = await readFile(list, 'utf8');
  await writeFile(list, at);
  await run('p5', DESK, async (pc) => {
    for (let index = 0; index < many; index += 1) {
      minutes(1);
      pc.edit(N, `otro ${index}\nuno\ndos\ntres\nde la laptop`);
      await pc.service.writer.publishNotes({ ignoreCalm: true });
    }
  });
  await writeFile(list, later);
  minutes(5);
  await run('p5', DESK, async (pc) => check('5p y con una version del medio', pc.text(N) === `otro ${many - 1}\nuno\ndos\ntres\nde la laptop\ny otra vez` && pc.store.list().length === 1, show(pc.store.list().map((note) => note.text))));
}

// 5s. La otra se quedo en una version del medio que esta nunca vio alla: verla, aunque no cambie nada, se anota.
{
  const N = 'del-medio';
  await sharedNote('s', N, 'uno\ndos');
  const list = vaultPaths.notesCopyFile(path.join(root, 's', 'respaldo'), vaultPaths.notesSourceIdFor(LAPTOP, path.join(root, 's', LAPTOP), process.platform));
  const before = await readFile(list, 'utf8');
  await run('s', DESK, async (pc) => pc.edit(N, 'uno\ndos\ntres'));
  minutes(5);
  await run('s', LAPTOP, async () => undefined);
  const mid = await readFile(list, 'utf8');
  await run('s', LAPTOP, async (pc) => pc.edit(N, 'uno\ndos\ntres\nde la laptop'));
  const later = await readFile(list, 'utf8');
  await writeFile(list, before);
  await run('s', DESK, async (pc) => {
    for (let index = 0; index < sync.MAX_VERSIONS + 10; index += 1) {
      minutes(1);
      pc.edit(N, `borrador ${index}\nuno\ndos\ntres`);
      await pc.service.writer.publishNotes({ ignoreCalm: true });
    }
  });
  await writeFile(list, mid);
  await run('s', DESK, async (pc) => check('5s (control) esa version ya esta incluida: no cambia nada', pc.text(N).startsWith('borrador') && !pc.text(N).includes('laptop')));
  await writeFile(list, later);
  minutes(5);
  await run('s', DESK, async (pc) => check('5s y lo que sigue desde ahi se junta', pc.text(N).startsWith('borrador') && pc.text(N).endsWith('tres\nde la laptop') && pc.store.list().length === 1, show(pc.store.list().map((note) => note.text))));
}

// 5t. El choque cuya nota aparte ya se conoce (estaba, o se cerro): se resuelve igual y no se repite.
for (const closed of [false, true]) {
  const dir = path.join(root, `choque-conocido-${closed}`);
  const peerId = 'Laptop-e1b2c3d4';
  const selfId = 'ESCRITORIO-e1b2c3d4';
  const mine = await storeAt(`choque-conocido-mia-${closed}`);
  const other = await storeAt(`choque-conocido-otra-${closed}`);
  for (const [store, text, at] of [[mine, 'la mia', 50], [other, 'la suya', 90]]) {
    store.create('n', 1);
    store.update('n', text, at);
  }
  const apart = clashNoteId('n', version('la mia', 50));
  mine.create(apart, 1);
  mine.update(apart, 'la mia', 60);
  if (closed) await mine.delete(apart);
  const state = new sync.NotesSyncState(path.join(dir, 'estado.json'));
  const own = [{ noteId: 'n', createdAt: 1, ...version('la mia', 50), version: { [selfId]: 2 } }];
  state.record('n', { ...version('la mia', 50), vector: { [selfId]: 2 } });
  const peers = [{ sourceId: peerId, host: 'Laptop', copiedAt: 1, closed: [], notes: [{ noteId: 'n', createdAt: 1, ...version('la suya', 90), version: { [selfId]: 1, [peerId]: 1 } }] }];
  const result = await sync.syncNotes({ dir, self: { sourceId: selfId, host: 'ESCRITORIO' }, own, peers, store: mine, state, now: 10_000_000 });
  check(`5t con la nota aparte ya ${closed ? 'cerrada' : 'en la lista'}, el choque se resuelve y no se repite`, mine.get('n').text === 'la suya' && mine.list().length === (closed ? 1 : 2) && same(result.apart, [apart]), show(mine.list()));
}

// 5q. El disco no toma la nota justo despues de cambiarla: no se anota que cambio.
{
  const dir = path.join(root, 'a-medias');
  const peerStore = await storeAt('a-medias-otra');
  peerStore.create('n', 1);
  peerStore.update('n', 'v1', 100);
  const peerState = new sync.NotesSyncState(path.join(root, 'a-medias-otra', 'estado.json'));
  const peerId = 'Laptop-c1b2c3d4';
  const selfId = 'ESCRITORIO-c1b2c3d4';
  await notesCopy.copyNotes(dir, { sourceId: peerId, host: 'Laptop', source: peerStore, stamper: peerState });
  const store = await storeAt('a-medias-mia');
  store.create('n', 1);
  store.update('n', 'v0', 50);
  const state = new sync.NotesSyncState(path.join(root, 'a-medias-mia', 'estado.json'));
  const own = (await notesCopy.copyNotes(dir, { sourceId: selfId, host: 'ESCRITORIO', source: store, stamper: state })).notes;
  const peers = await notesCopy.listNotesCopies(dir, selfId);
  const real = store.flush.bind(store);
  let flushes = 0;
  store.flush = async () => ((flushes += 1) === 1 ? real() : false);
  const input = { dir, self: { sourceId: selfId, host: 'ESCRITORIO' }, own, peers, store, state, now: 10_000_000 };
  await sync.syncNotes(input);
  check('5q la nota cambio pero lo anotado sigue siendo lo de antes', store.get('n').text === 'v1' && state.current('n').text === 'v0' && same(state.current('n').vector, { [selfId]: 1 }) && state.base(peerId, 'n') === null);
  store.flush = real;
  const next = (await notesCopy.copyNotes(dir, { sourceId: selfId, host: 'ESCRITORIO', source: store, stamper: state })).notes;
  await sync.syncNotes({ ...input, own: next });
  check('5q y en la vuelta siguiente se acomoda', state.current('n').text === 'v1' && state.base(peerId, 'n')?.text === 'v1');
  check('5q lo que se tomo de otra PC queda entre las versiones conocidas', state.history('n').some((entry) => entry.text === 'v1' && same(entry.vector, { [peerId]: 1 })), show(state.history('n')));
}

// 5r. Una imagen que no es imagen no entra: lo que queda no es la version de la otra, y lo dice.
{
  const dir = path.join(root, 'sin-imagen');
  const peerId = 'Laptop-d1b2c3d4';
  const selfId = 'ESCRITORIO-d1b2c3d4';
  const fake = Buffer.from('no soy una imagen');
  const store = await storeAt('sin-imagen');
  store.create('n', 1);
  store.update('n', 'v0', 50);
  const state = new sync.NotesSyncState(path.join(root, 'sin-imagen', 'estado.json'));
  const own = (await notesCopy.copyNotes(dir, { sourceId: selfId, host: 'ESCRITORIO', source: store, stamper: state })).notes;
  await mkdir(path.dirname(vaultPaths.notesCopyFile(dir, peerId)), { recursive: true });
  const listOf = (extra) => JSON.stringify({ format: 1, host: 'Laptop', copiedAt: 1, notes: [{ noteId: 'n', text: 'v1', createdAt: 1, updatedAt: 100, images: [{ imageId: 'i', mediaType: 'image/png', bytes: fake.length, asset: assetOf(fake) }], files: [], ...extra }] });
  await writeFile(vaultPaths.notesAssetFile(dir, assetOf(fake)), fake);
  await writeFile(vaultPaths.notesCopyFile(dir, peerId), listOf({ version: { [selfId]: 1, [peerId]: 1 } }));
  await sync.syncNotes({ dir, self: { sourceId: selfId, host: 'ESCRITORIO' }, own, peers: await notesCopy.listNotesCopies(dir, selfId), store, state, now: 10_000_000 });
  check('5r entra el texto sin la imagen, y es una edicion de esta PC: la misma cuenta con otro contenido no se notaria nunca',
    store.get('n').text === 'v1' && store.get('n').images.length === 0 && same(state.current('n').vector, { [selfId]: 2, [peerId]: 1 }), show(state.current('n')));
  // Y lo de una PC que no dice que ediciones incluye, tambien.
  const before = state.current('n').vector;
  const published = (await notesCopy.copyNotes(dir, { sourceId: selfId, host: 'ESCRITORIO', source: store, stamper: state })).notes;
  await writeFile(vaultPaths.notesCopyFile(dir, peerId), listOf({ text: 'v2', updatedAt: 200, images: [] }));
  await sync.syncNotes({ dir, self: { sourceId: selfId, host: 'ESCRITORIO' }, own: published, peers: await notesCopy.listNotesCopies(dir, selfId), store, state, now: 10_000_000 });
  check('5r lo que se toma de una PC que no las cuenta tambien es una edicion de esta', store.get('n').text === 'v2' && compareVectors(before, state.current('n').vector) === 'before', show(state.current('n')));
}

// 5l. Tres PCs.
{
  const N = 'tres';
  await sharedNote('l', N, 'uno');
  const third = 'TERCERA';
  await run('l', third, async (pc) => pc.service.importNotes(pc.service.status().notesElsewhere.find((entry) => entry.host === DESK).sourceId));
  minutes(5);
  await run('l', third, async (pc) => pc.edit(N, 'uno\nde la tercera'));
  minutes(5);
  check('5l llega de la tercera a la laptop', (await textIn('l', LAPTOP, N)) === 'uno\nde la tercera');
  minutes(5);
  await run('l', LAPTOP, async (pc) => pc.edit(N, 'cero\nuno\nde la tercera'));
  minutes(5);
  check('5l y de la laptop a la escritorio, que tenia la primera', (await textIn('l', DESK, N)) === 'cero\nuno\nde la tercera');
  check('5l y de vuelta a la tercera', (await textIn('l', third, N)) === 'cero\nuno\nde la tercera');
  for (const name of [DESK, LAPTOP, third, DESK]) check(`5l con todo igual ${name} no cambia`, (await textIn('l', name, N)) === 'cero\nuno\nde la tercera');
  check('5l sin notas de mas', (await run('l', DESK, async (pc) => pc.store.list().length)) === 1);
}

// 5m. La otra PC con una version anterior de la app: publica lo suyo y no toma nada.
{
  const N = 'anterior';
  await sharedNote('m', N, 'uno\ndos');
  const oldList = vaultPaths.notesCopyFile(path.join(root, 'm', 'respaldo'), vaultPaths.notesSourceIdFor(LAPTOP, path.join(root, 'm', LAPTOP), process.platform));
  const publish = async (text, updatedAt) => {
    const list = JSON.parse(await readFile(oldList, 'utf8'));
    delete list.closed;
    list.notes = list.notes.map(({ version: _version, ...note }) => (note.noteId === N ? { ...note, text, updatedAt } : note));
    await writeFile(oldList, JSON.stringify(list));
  };
  await run('m', DESK, async (pc) => pc.edit(N, 'uno\ndos\nde la escritorio'));
  minutes(5);
  await publish('cero\nuno\ndos', clock.now);
  minutes(5);
  check('5m lo que edita la anterior llega y se junta', (await textIn('m', DESK, N)) === 'cero\nuno\ndos\nde la escritorio');
  check('5m y no se repite en cada arranque', (await textIn('m', DESK, N)) === 'cero\nuno\ndos\nde la escritorio');
  minutes(5);
  await publish('cero\nuno\ndos\ntres', clock.now);
  const after = await textIn('m', DESK, N);
  check('5m ni se pierde lo de la escritorio con la edicion siguiente', after.includes('de la escritorio') && after.includes('tres'), show(after));
}

// ---------------------------------------------------------------------------
// 6. Cuando se publica
// ---------------------------------------------------------------------------

{
  const N = 'publicar';
  const pc = await openPc('p', DESK);
  // La primera pasada, la del arranque, ya corrio.
  await waitFor(() => pc.service.writer.snapshot().lastPassAt !== null && pc.service.writer.snapshot().activity === 'idle');
  const passAt = pc.service.writer.snapshot().lastPassAt;
  clock.now += 1;
  pc.store.create(N, clock.now);
  pc.edit(N, 'una idea');
  const timer = pc.timers.active().find((handle) => handle.ms === NOTES_CALM_MS);
  check('6 una nota nueva espera su calma, con su temporizador', timer !== undefined && NOTES_CALM_MS <= 10_000 && !(await exists(vaultPaths.notesCopyFile(pc.dir, pc.sourceId))), show(pc.timers.active().map((handle) => handle.ms)));
  pc.edit(N, 'una idea mas larga');
  check('6 cada tecla vuelve a empezar la espera, con un solo temporizador', timer.cleared && pc.timers.active().filter((handle) => handle.ms === NOTES_CALM_MS).length === 1);
  check('6 y no pide una pasada: con un agente trabajando, la pasada puede esperar mucho', !pc.timers.active().some((handle) => handle.ms === 5_000 && handle !== pc.timers.active().find((entry) => entry.ms === NOTES_CALM_MS)));
  check('6 antes de la calma no sale', (await pc.service.writer.publishNotes()) === null && pc.service.writer.publishedNotes() === null);
  clock.now += NOTES_CALM_MS;
  pc.timers.fire(pc.timers.active().find((handle) => handle.ms === NOTES_CALM_MS));
  check('6 pasada la calma sale sola, sin ninguna pasada', (await waitFor(async () => (await exists(vaultPaths.notesCopyFile(pc.dir, pc.sourceId))) && (await pc.listed()).notes[0].text === 'una idea mas larga')) && pc.service.writer.snapshot().lastPassAt === passAt, show({ passAt, now: pc.service.writer.snapshot().lastPassAt }));
  check('6 y queda publicada', (await waitFor(() => pc.service.writer.publishedNotes() !== null)) && pc.service.writer.publishedNotes()[0].text === 'una idea mas larga');

  // Lo que cambia mientras se escribe no se pierde.
  pc.edit(N, 'v1');
  const publishing = pc.service.writer.publishNotes({ ignoreCalm: true });
  await turn();
  pc.edit(N, 'v2');
  await publishing;
  check('6 lo que cambia mientras se publica queda por publicar', pc.service.writer.publishedNotes() === null);
  await pc.service.writer.publishNotes({ ignoreCalm: true });
  check('6 y sale en la siguiente', (await pc.listed()).notes[0].text === 'v2');
  await pc.close();
  pc.edit(N, 'despues de cerrar');
  check('6 cerrada no se publica nada mas', (await pc.service.writer.publishNotes({ ignoreCalm: true })) === null && (await pc.listed()).notes[0].text === 'v2' && pc.timers.active().length === 0, show(pc.timers.active().map((handle) => handle.ms)));
}

{
  // El sincronizador tiene el archivo tomado: se reintenta.
  let blocked = true;
  const writeDeps = { ...DEFAULT_WRITE_DEPS, platform: 'linux', rename: async (from, to) => {
    if (blocked && to.endsWith('notes.json') && to.includes('respaldo')) throw Object.assign(new Error('tomado'), { code: 'EPERM' });
    return DEFAULT_WRITE_DEPS.rename(from, to);
  } };
  const pc = await openPc('q', DESK, { writeDeps });
  await waitFor(() => pc.service.writer.snapshot().lastPassAt !== null && pc.service.writer.snapshot().activity === 'idle');
  pc.store.create('n1', clock.now);
  pc.edit('n1', 'una idea');
  clock.now += NOTES_CALM_MS;
  const scanTimers = new Set(pc.timers.active());
  pc.timers.fire(pc.timers.active().find((handle) => handle.ms === NOTES_CALM_MS));
  const retryTimer = () => pc.timers.active().find((handle) => handle.ms === NOTES_RETRY_MS && !scanTimers.has(handle));
  const retry = await waitFor(() => retryTimer() !== undefined);
  check('6 si no se pudo escribir, se dice y se reintenta', retry && show(pc.service.status().lastError).includes('vaultNotesFailed') && pc.service.writer.publishedNotes() === null, show(pc.service.status().lastError));
  blocked = false;
  clock.now += NOTES_RETRY_MS;
  pc.timers.fire(retryTimer());
  check('6 y sale', await waitFor(async () => (await exists(vaultPaths.notesCopyFile(pc.dir, pc.sourceId))) && (await pc.listed()).notes[0].text === 'una idea'));
  check('6 y el aviso se va solo: las notas no esperan una pasada, su aviso tampoco', await waitFor(() => pc.service.status().lastError === null), show(pc.service.status().lastError));
  await pc.close();
}

{
  // Cerrar con una vuelta a medias y con una publicacion en curso.
  const N = 'cierre';
  await sharedNote('r', N, 'antes');
  await run('r', LAPTOP, async (pc) => pc.edit(N, 'despues'));
  minutes(5);
  const desk = await openPc('r', DESK);
  desk.edit(N, 'despues y algo mas');
  const [a, b] = [desk.service.writer.publishNotes({ ignoreCalm: true }), desk.close()];
  await Promise.all([a, b]);
  check('6 cerrar con una publicacion en curso espera y deja la ultima', (await desk.listed()).notes[0].text === 'despues y algo mas');
  const again = desk.service.close({ live: [], exited: Promise.resolve(), until: clock.now });
  check('6 cerrar dos veces no rompe nada', (await again.then(() => true, () => false)) === true);
}

// ---------------------------------------------------------------------------
// 7. El cableado: lo que no se ve en las pruebas de arriba
// ---------------------------------------------------------------------------

{
  const serverSrc = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const read = async (name) => (await readFile(path.join(serverSrc, name), 'utf8')).replace(/\r\n/g, '\n');
  const index = await read('index.ts');
  const shutdown = index.slice(index.indexOf('const shutdown = (): void => {'), index.indexOf("process.on('SIGINT', shutdown);"));
  check('7 al cerrar, las notas y las listas salen antes de tocar las CLIs',
    shutdown.indexOf('vault.flushLists()') > 0 && shutdown.indexOf('vault.flushLists()') < shutdown.indexOf('registry.disposeAll()') && shutdown.indexOf('notes.flush()') < shutdown.indexOf('registry.disposeAll()'));
  check('7 y las conversaciones despues, con las CLIs cerradas',
    /const exited = registry\.disposeAll\(\);[\s\S]*vault\.close\(\{ live, exited, until: startedAt \+ CLOSE_COPY_MS \}\)/.test(shutdown) && shutdown.includes('copied,'));
  check('7 hay un limite para todo', /setTimeout\(\(\) => process\.exit\(0\), CLOSE_LIMIT_MS\)/.test(shutdown) && /const CLOSE_LIMIT_MS = 6_000;/.test(index) && /const CLOSE_COPY_MS = 3_500;/.test(index));
  check('7 cerrar la ventana en Windows es cerrar la app, y solo en Windows', /if \(process\.platform === 'win32'\) process\.on\('SIGHUP', shutdown\);/.test(index));
  const scripts = JSON.parse(await readFile(path.join(serverSrc, '..', 'package.json'), 'utf8')).scripts;
  check('7 el servidor no corre detras del lanzador de tsx: con el ocupado, lo mataba antes de enterarse del Ctrl+C',
    /^node --import tsx src\/index\.ts$/.test(scripts.dev) && /^node --import tsx src\/index\.ts --prod$/.test(scripts.start), show([scripts.dev, scripts.start]));
  const socket = await read('terminal-socket.ts');
  check('7 lo tecleado lleva su rev, y lo que se junto vuelve tambien a quien escribio',
    /notes\.updateFrom\(message\.noteId, message\.text, message\.rev\)/.test(socket) && /if \(outcome === 'merged'\) broadcast\(/.test(socket));
  check('7 lo que llega de otra PC se le manda a todas las ventanas, y se suelta al apagar',
    /notes\.onReplaced\(\(\) => broadcast\(\{ type: 'notes\.list'/.test(socket) && socket.includes('stopNotesReplaced();'));
  const parse = shared.parseClientMessage ?? shared.parseClient;
  const parsed = (value) => parse(JSON.stringify(value));
  check('7 los mensajes nuevos pasan el parser',
    same(parsed({ type: 'notes.update', noteId: 'n', text: 't', rev: 4 }), { type: 'notes.update', noteId: 'n', text: 't', rev: 4 }) &&
    same(parsed({ type: 'notes.update', noteId: 'n', text: 't' }), { type: 'notes.update', noteId: 'n', text: 't' }) &&
    same(parsed({ type: 'notes.update', noteId: 'n', text: 't', rev: 'x' }), { type: 'notes.update', noteId: 'n', text: 't' }) &&
    same(parsed({ type: 'notes.undo', noteId: 'n' }), { type: 'notes.undo', noteId: 'n' }) && parsed({ type: 'notes.undo' }) === null &&
    same(parsed({ type: 'notes.keep', noteId: 'n' }), { type: 'notes.keep', noteId: 'n' }) && parsed({ type: 'notes.keep', noteId: 7 }) === null);
  check('7 un aviso de cerrada mal formado se descarta solo', same(shared.parseNote({ noteId: 'n', text: 't', images: [], createdAt: 1, updatedAt: 1, from: { host: '' }, clash: 'x', rev: 'y' }), { noteId: 'n', text: 't', images: [], files: [], createdAt: 1, updatedAt: 1 }));
}

// ---------------------------------------------------------------------------
// 8. La pagina: el cursor, lo tecleado que todavia viaja y lo que se muestra
// ---------------------------------------------------------------------------

{
  const { caretAfterChange, withTyped, TYPED_HOLD_MS } = await import('../../web/src/note-editing.ts');
  const at = (before, after, marked) => {
    const caret = marked.indexOf('|');
    return caretAfterChange(before, after, caret);
  };
  check('8 el cursor antes de lo que cambio no se mueve', at('uno\ndos', 'uno\ndos\ntres', 'un|o\ndos') === 2);
  check('8 despues, se corre con el texto', at('uno\ndos', 'cero\nuno\ndos', 'uno\nd|os') === 'cero\nuno\nd'.length && at('cero\nuno\ndos', 'uno\ndos', 'cero\nuno\ndos|') === 'uno\ndos'.length);
  check('8 adentro, queda al final de lo nuevo', at('a-viejos-z', 'a-nuevo mas largo-z', 'a-vie|jos-z') === 'a-nuevo mas largo'.length);
  check('8 nunca se sale del texto', ['', 'a', 'abc', 'xabc', 'abcx', 'zzzz'].every((before) => ['', 'a', 'abcabc', 'b'].every((after) => Array.from({ length: before.length + 1 }, (_, caret) => caretAfterChange(before, after, caret)).every((caret) => caret >= 0 && caret <= after.length))));
  check('8 sin cambio queda igual', caretAfterChange('abc', 'abc', 2) === 2);

  const note = (text, extra = {}) => ({ noteId: 'n', text, images: [], createdAt: 1, updatedAt: 1, ...extra });
  const typed = new Map([['n', { text: 'lo tecleado', rev: 0, at: 1_000 }]]);
  check('8 una lista por otra nota no pisa lo que se acaba de teclear', withTyped([note('unas teclas atras')], typed, 1_500)[0].text === 'lo tecleado');
  check('8 pasado un instante manda el servidor', withTyped([note('la del servidor')], typed, 1_000 + TYPED_HOLD_MS)[0].text === 'la del servidor');
  check('8 si el texto se reemplazo, manda el servidor', withTyped([note('la de la otra PC', { rev: 7 })], typed, 1_500)[0].text === 'la de la otra PC');
  check('8 y lo tecleado encima de un reemplazo se respeta', withTyped([note('la de la otra PC', { rev: 7 })], new Map([['n', { text: 'la de la otra PC!', rev: 7, at: 1_000 }]]), 1_500)[0].text === 'la de la otra PC!');
  check('8 las demas notas no se tocan', withTyped([note('x', { noteId: 'm' })], typed, 1_500)[0].text === 'x');

  const webSrc = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'src');
  const read = async (name) => (await readFile(path.join(webSrc, name), 'utf8')).replace(/\r\n/g, '\n');
  const useNotes = await read('useNotes.ts');
  const panel = await read('NotesPanel.tsx');
  check('8 lo tecleado viaja con el rev del texto sobre el que se tecleo, 0 si no tiene',
    /const rev = current\.current\.find\(\(note\) => note\.noteId === noteId\)\?\.rev \?\? 0;/.test(useNotes) && /type: 'notes\.update', noteId, text, rev \}/.test(useNotes));
  check('8 la lista pasa por lo tecleado, y deshacer lo olvida antes de pedirlo',
    /setNotes\(withTyped\(message\.notes, typed\.current, Date\.now\(\)\)\)/.test(useNotes) && /typed\.current\.delete\(noteId\);\n\s*connection\.send\(\{ type: 'notes\.undo', noteId \}\)/.test(useNotes));
  check('8 el pie dice de donde llego y ofrece deshacer solo si se puede', /note\.from !== undefined && \(\n\s*<button[^>]*onClick=\{\(\) => notes\.undoUpdate\(note\.noteId\)\}/.test(panel));
  check('8 cerrada en otra PC: se dice y no se cierra sola', /closedIn !== null && !closing && \(/.test(panel) && /onClick=\{\(\) => notes\.keep\(note\.noteId\)\}/.test(panel) && !/useEffect\([^)]*closedIn/.test(panel));
  check('8 el cursor se acomoda solo si el cuadro tenia otro texto', /if \(before === null \|\| before\.text === note\.text\) return;/.test(panel) && /document\.activeElement === element/.test(panel));
  check('8 y la pagina recibe las cerradas', (await read('App.tsx')).includes('closedElsewhere={vault.status?.notesClosedElsewhere ?? []}'));
}

check('nada de lo anterior dejo un aviso en el log, salvo el del archivo tomado',
  warnings.every((line) => line.includes('tomado')), show(warnings.filter((line) => !line.includes('tomado')).slice(0, 5)));

// Un almacen guarda medio segundo despues de cada cambio: sin sacarlo antes, el de
// las ultimas pruebas escribia en la carpeta mientras se borraba, y a veces el
// chequeo terminaba con ENOTEMPTY y todo lo demas bien (22-12-2026).
await Promise.all(openStores.map((store) => store.flush()));
await rm(root, { recursive: true, force: true });
console.log(failures === 0 ? '\nTODO OK' : `\n${failures} FALLO(S)`);
process.exit(failures === 0 ? 0 : 1);
