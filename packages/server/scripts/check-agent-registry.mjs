/**
 * Chequeo de los adaptadores de CLI y de lo que viaja con ellos.
 *
 *   npx tsx scripts/check-agent-registry.mjs
 *
 * El refactor que separa lo generico de lo que es de una CLI promete una sola
 * cosa: con Claude Code sola, la app hace exactamente lo que hacia. Todo lo que
 * puede romper esa promesa sin que se note a ojo tiene su caso aca — una
 * capacidad mal puesta esconde un control sin que falle nada, un argumento de
 * lanzamiento distinto cambia el modo de arranque, y un entorno con una
 * variable de mas es una violacion de la regla 2.1.
 *
 * Trabaja con `HOME`, `USERPROFILE`, `APPDATA`, `XDG_CONFIG_HOME` y `CODEX_HOME`
 * apuntando a una carpeta temporal propia, fijadas **antes** de importar nada:
 * nunca lee ni escribe el `~/.claude` ni el `~/.codex` de verdad. No importa
 * nada que cargue `node-pty`.
 */

import { existsSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setLocale } from '../../web/src/i18n/index.ts';
import { serverTextMessage as esText } from '../../web/src/i18n/server-text.ts';

// Los textos de la interfaz salen de `t()` (§6.23): este chequeo los compara
// con el español de siempre, así que lo fija antes de la primera comparación.
await setLocale('es');

const root = await mkdtemp(path.join(os.tmpdir(), 'aw-agents-'));
const home = path.join(root, 'home');
await mkdir(home, { recursive: true });
process.env['HOME'] = home;
process.env['USERPROFILE'] = home;
process.env['APPDATA'] = path.join(root, 'appdata');
process.env['XDG_CONFIG_HOME'] = path.join(root, 'xdg');
// El registro de la app tambien trae el adaptador de Codex (hito 25).
process.env['CODEX_HOME'] = path.join(root, 'codex');
// Y el de OpenCode (hito 26): sus carpetas, adentro de la temporal.
process.env['XDG_DATA_HOME'] = path.join(root, 'xdg-data');
process.env['XDG_CACHE_HOME'] = path.join(root, 'xdg-cache');
process.env['XDG_STATE_HOME'] = path.join(root, 'xdg-state');
delete process.env['OPENCODE_DB'];
delete process.env['OPENCODE_MODELS_PATH'];
delete process.env['OPENCODE_MODELS_URL'];

const shared = await import('@agent-workbench/shared');
const {
  AGENT_IDS,
  MEMORY_AGENT_IDS,
  NO_CAPABILITIES,
  asArrayFiltered,
  normalizeCwdKey,
  parseClientMessage,
  parseAgentCapabilities,
  parseAgentInfo,
  parsePermissionCycle,
  shouldOfferAgentChoice,
} = shared;

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FALLO'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!ok) failures++;
};

/** Igualdad estructural, con el orden de las claves normalizado. */
const sameShape = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
}

// ---------------------------------------------------------------------------
// 1. La clave de proyecto
// ---------------------------------------------------------------------------

const keyCases = [
  ['win32', 'D:\\agent explorer\\', 'd:\\agent explorer'],
  ['win32', 'd:/Agent Explorer', 'd:\\agent explorer'],
  ['win32', '\\\\?\\D:\\agent explorer', 'd:\\agent explorer'],
  ['win32', '\\\\?\\UNC\\srv\\share\\x\\', '\\\\srv\\share\\x'],
  ['win32', '\\\\srv\\\\share\\\\x', '\\\\srv\\share\\x'],
  ['win32', 'C:\\', 'c:\\'],
  ['win32', 'C:\\\\', 'c:\\'],
  ['linux', '/home/u/p/', '/home/u/p'],
  ['linux', '//home//u', '/home/u'],
  ['linux', '/', '/'],
  ['darwin', '/Users/u/p//', '/Users/u/p'],
  ['win32', '', ''],
  ['linux', '', ''],
];
for (const [platform, input, expected] of keyCases) {
  const got = normalizeCwdKey(input, platform);
  check(`clave ${platform} ${JSON.stringify(input)} -> ${JSON.stringify(expected)}`, got === expected, JSON.stringify(got));
}
check(
  'win32: "D:\\Mi App" y "D:\\Mi-App" no se juntan',
  normalizeCwdKey('D:\\Mi App', 'win32') !== normalizeCwdKey('D:\\Mi-App', 'win32'),
);
check(
  'linux: las mayusculas importan',
  normalizeCwdKey('/Home/u', 'linux') !== normalizeCwdKey('/home/u', 'linux'),
);

// Con que cwd se reanuda una sesion desde la barra lateral.
{
  const { resumeCwdFor } = shared;
  check('reanudar: la sesion sin cwd usa el del proyecto', resumeCwdFor('', 'D:\\Agent X', 'win32') === 'D:\\Agent X');
  check('reanudar: el cwd de la sesion si difiere en algo que cambia el slug (barra final)',
    resumeCwdFor('D:\\Agent X\\', 'D:\\Agent X', 'win32') === 'D:\\Agent X\\');
  check('reanudar: un \\\\?\\ de mas tambien usa el de la sesion',
    resumeCwdFor('\\\\?\\D:\\Agent X', 'D:\\Agent X', 'win32') === '\\\\?\\D:\\Agent X');
  check('reanudar en win32: si solo cambian las mayusculas, el del proyecto, como antes del Hito 24',
    resumeCwdFor('d:\\agent x', 'D:\\Agent X', 'win32') === 'D:\\Agent X');
  check('reanudar en linux: otras mayusculas son otra carpeta, el de la sesion',
    resumeCwdFor('/home/agent-x', '/home/Agent-X', 'linux') === '/home/agent-x');
  check('reanudar: iguales, cualquiera', resumeCwdFor('D:\\Agent X', 'D:\\Agent X', 'win32') === 'D:\\Agent X');
}

// ---------------------------------------------------------------------------
// 6. Parsers de shared (lo que existe desde el paso 1)
// ---------------------------------------------------------------------------

check('parseAgentCapabilities({}) no declara nada', sameShape(parseAgentCapabilities({}), NO_CAPABILITIES));
check('parseAgentCapabilities de algo que no es objeto no declara nada',
  sameShape(parseAgentCapabilities('x'), NO_CAPABILITIES) && sameShape(parseAgentCapabilities(null), NO_CAPABILITIES));
{
  const voice = { defaultMode: 'dictation', modes: [{ mode: 'dictation', control: 'antigravity-dictation' }, { mode: 'live', control: 'antigravity-live' }] };
  const valid = parseAgentCapabilities({ nativeVoice: voice }).nativeVoice;
  const invalid = parseAgentCapabilities({ nativeVoice: { ...voice, modes: [{ mode: 'dictation', control: 'unknown' }] } }).nativeVoice;
  check('voz nativa ausente queda deshabilitada', parseAgentCapabilities({}).nativeVoice == null);
  check('voz nativa acepta las combinaciones medidas', sameShape(valid, voice) && invalid == null, JSON.stringify({ valid, invalid }));
  check('agent.voice acepta inicio, fin y cancelación para una terminal conocida',
    ['start', 'stop', 'cancel'].every((action) => parseClientMessage(JSON.stringify({ type: 'agent.voice', terminalId: 't-voice', mode: 'dictation', action })) !== null));
  check('agent.voice rechaza modos y acciones desconocidos',
    parseClientMessage(JSON.stringify({ type: 'agent.voice', terminalId: 't-voice', mode: 'speech', action: 'start' })) === null &&
    parseClientMessage(JSON.stringify({ type: 'agent.voice', terminalId: 't-voice', mode: 'live', action: 'toggle' })) === null);
}
{
  const wrong = parseAgentCapabilities({
    resume: 'true',
    rewind: 1,
    plans: true,
    imagesByPath: 'otro-estilo',
    fileMentions: 'at',
    contextWindowSource: 42,
    models: [{ value: 'opus', label: 'Opus', family: 'opus', long: 'no', window: 200000 }],
    efforts: [],
    permissionCycle: { modes: ['auto'], launchMode: 'auto', keyLabel: '' },
  });
  check('un booleano que no es true cae a false', wrong.resume === false && wrong.rewind === false && wrong.plans === true);
  // Hito 64: las dos de volver atras con Codex. Ausentes o no true, no estan, y un servidor anterior no las manda.
  const keeps = parseAgentCapabilities({ rewind: true, rewindKeepsFiles: true, editSentByRewind: true });
  const loose = parseAgentCapabilities({ rewind: true, rewindKeepsFiles: 'true', editSentByRewind: 1 });
  check('hito 64: rewindKeepsFiles y editSentByRewind solo con true',
    keeps.rewindKeepsFiles === true && keeps.editSentByRewind === true &&
      loose.rewindKeepsFiles === undefined && loose.editSentByRewind === undefined && !('rewindKeepsFiles' in parseAgentCapabilities({})),
    JSON.stringify({ keeps, loose }));
  const editSent = parseClientMessage(JSON.stringify({ type: 'agent.editSent', terminalId: 't1', eventId: 'line-7', requestId: 'r1' }));
  check('hito 64: agent.editSent se lee, y sin el mensaje o el pedido no',
    sameShape(editSent, { type: 'agent.editSent', terminalId: 't1', eventId: 'line-7', requestId: 'r1' }) &&
      parseClientMessage(JSON.stringify({ type: 'agent.editSent', terminalId: 't1', requestId: 'r1' })) === null &&
      parseClientMessage(JSON.stringify({ type: 'agent.editSent', terminalId: 't1', eventId: 'line-7' })) === null,
    JSON.stringify(editSent));
  check('un literal desconocido cae a null', wrong.imagesByPath === null && wrong.fileMentions === 'at' && wrong.contextWindowSource === null);
  check('una opcion de modelo mal formada invalida la lista', wrong.models === null, JSON.stringify(wrong.models));
  check('una lista de esfuerzos vacia es null', wrong.efforts === null);
  check('un ciclo sin nombre de tecla es null', wrong.permissionCycle === null);
}
// Hito 29: la capacidad nueva cae a false si falta o no es true (un servidor
// anterior no la manda, y eso no puede encender un candado).
check('29 waitingBlocksSubmit ausente es false, y NO_CAPABILITIES la declara en false',
  parseAgentCapabilities({ statusSource: true }).waitingBlocksSubmit === false && NO_CAPABILITIES.waitingBlocksSubmit === false);
check('29 waitingBlocksSubmit que no es true cae a false; true se lee',
  parseAgentCapabilities({ waitingBlocksSubmit: 'true' }).waitingBlocksSubmit === false &&
  parseAgentCapabilities({ waitingBlocksSubmit: 1 }).waitingBlocksSubmit === false &&
  parseAgentCapabilities({ waitingBlocksSubmit: true }).waitingBlocksSubmit === true);
// Hito 45: un servidor anterior no la manda, y sin ella no hay boton de forzar el envio.
check('45 forceSend ausente es false, y NO_CAPABILITIES la declara en false',
  parseAgentCapabilities({ statusSource: true }).forceSend === false && NO_CAPABILITIES.forceSend === false);
check('45 forceSend que no es true cae a false; true se lee',
  parseAgentCapabilities({ forceSend: 'true' }).forceSend === false &&
  parseAgentCapabilities({ forceSend: 1 }).forceSend === false &&
  parseAgentCapabilities({ forceSend: true }).forceSend === true);
// §6.35.1: un servidor anterior no la manda, y sin ella no hay Editar en la cola.
check('E1 editQueue ausente es false, y NO_CAPABILITIES la declara en false',
  parseAgentCapabilities({ forceSend: true }).editQueue === false && NO_CAPABILITIES.editQueue === false);
check('E1 editQueue que no es true cae a false; true se lee',
  parseAgentCapabilities({ editQueue: 'true' }).editQueue === false &&
  parseAgentCapabilities({ editQueue: 1 }).editQueue === false &&
  parseAgentCapabilities({ editQueue: true }).editQueue === true);
// Hito 51: un servidor anterior no la manda, y ahi no se programa nada.
check('51.1 scheduledSend ausente es false, y NO_CAPABILITIES la declara en false',
  parseAgentCapabilities({ readySignal: true }).scheduledSend === false && NO_CAPABILITIES.scheduledSend === false);
check('51.1 scheduledSend que no es true cae a false; true se lee',
  parseAgentCapabilities({ scheduledSend: 'true' }).scheduledSend === false &&
  parseAgentCapabilities({ scheduledSend: 1 }).scheduledSend === false &&
  parseAgentCapabilities({ scheduledSend: true }).scheduledSend === true);
// Hito 63: un servidor anterior no la manda, y ahi la nota sale solo con `readySignal`.
check('63 firstMessageSend ausente no se inventa, y NO_CAPABILITIES no la declara',
  parseAgentCapabilities({ readySignal: true }).firstMessageSend === undefined && NO_CAPABILITIES.firstMessageSend === undefined);
check('63 firstMessageSend que no es true no se lee; true se lee',
  parseAgentCapabilities({ firstMessageSend: 'true' }).firstMessageSend === undefined &&
  parseAgentCapabilities({ firstMessageSend: 1 }).firstMessageSend === undefined &&
  parseAgentCapabilities({ firstMessageSend: true }).firstMessageSend === true);
// Hito 54: un servidor anterior no la manda, y ahi ninguna conversacion se pasa a una rama.
check('54.1 moveToWorktree ausente es false, y NO_CAPABILITIES la declara en false',
  parseAgentCapabilities({ resume: true }).moveToWorktree === false && NO_CAPABILITIES.moveToWorktree === false);
check('54.1 moveToWorktree que no es true cae a false; true se lee',
  parseAgentCapabilities({ moveToWorktree: 'true' }).moveToWorktree === false &&
  parseAgentCapabilities({ moveToWorktree: 1 }).moveToWorktree === false &&
  parseAgentCapabilities({ moveToWorktree: true }).moveToWorktree === true);
// Hito 49: un servidor anterior no la manda, y sin ella ninguna CLI se ofrece en solo lectura.
check('49 readOnlyLaunch ausente es null, y NO_CAPABILITIES la declara null',
  parseAgentCapabilities({ statusSource: true }).readOnlyLaunch === null && NO_CAPABILITIES.readOnlyLaunch === null);
check('49 una proteccion o un modo que no se conocen la anulan entera; una valida pasa tal cual',
  parseAgentCapabilities({ readOnlyLaunch: { mode: 'plan', guard: 'otra' } }).readOnlyLaunch === null &&
  parseAgentCapabilities({ readOnlyLaunch: { mode: 'raro', guard: 'cli' } }).readOnlyLaunch === null &&
  parseAgentCapabilities({ readOnlyLaunch: true }).readOnlyLaunch === null &&
  sameShape(parseAgentCapabilities({ readOnlyLaunch: { mode: null, guard: 'tools' } }).readOnlyLaunch, { mode: null, guard: 'tools' }) &&
  sameShape(parseAgentCapabilities({ readOnlyLaunch: { mode: 'plan', guard: 'cli' } }).readOnlyLaunch, { mode: 'plan', guard: 'cli' }));
{
  const models = [
    { value: 'default', label: 'Por defecto', family: '', long: false, window: null },
    { value: 'x[1m]', label: 'X', family: 'x', long: true, window: 1000000 },
  ];
  const parsed = parseAgentCapabilities({ models, efforts: [{ value: 'low', label: 'Bajo' }] });
  check('las opciones de modelo validas pasan enteras, con ventana null incluida', sameShape(parsed.models, models), JSON.stringify(parsed.models));
  check('los esfuerzos validos pasan', sameShape(parsed.efforts, [{ value: 'low', label: 'Bajo' }]));
}

const cycle = { modes: ['auto', 'default', 'acceptEdits', 'plan'], launchMode: 'auto', keyLabel: 'shift+tab', approvesPendingOnCycle: false };
check('un ciclo valido se lee tal cual', sameShape(parsePermissionCycle(cycle), cycle));
check('un ciclo con un modo que no se conoce es null', parsePermissionCycle({ ...cycle, modes: ['auto', 'yolo'] }) === null);
check('un ciclo vacio es null', parsePermissionCycle({ ...cycle, modes: [] }) === null);
check('un punto de partida fuera del ciclo es null', parsePermissionCycle({ ...cycle, modes: ['default', 'plan'] }) === null);

const info = {
  id: 'claude-code',
  label: 'Claude Code',
  command: 'claude',
  available: true,
  version: '2.1.263',
  installUrl: 'https://example.com',
  missingMessage: null,
  capabilities: { resume: true },
  environmentNotice: 'child-session-marker',
};
const parsedInfo = parseAgentInfo(info);
check('parseAgentInfo lee una CLI conocida', parsedInfo !== null && parsedInfo.id === 'claude-code' && parsedInfo.available && parsedInfo.version === '2.1.263');
check('y sus capacidades pasan por su parser', parsedInfo?.capabilities.resume === true && parsedInfo?.capabilities.plans === false);
check('parseAgentInfo con un id que no se conoce es null', parseAgentInfo({ ...info, id: 'nope' }) === null);
check('parseAgentInfo sin label es null', parseAgentInfo({ ...info, label: undefined }) === null);
{
  const bare = parseAgentInfo({ ...info, available: 'yes', version: undefined, environmentNotice: 'otro' });
  check('available que no es true es false; ausentes son null',
    bare !== null && bare.available === false && bare.version === null && bare.environmentNotice === null);
}

const available = (id) => ({ ...parsedInfo, id, available: true });
const missing = (id) => ({ ...parsedInfo, id, available: false });
check('una disponible y una no: no se ofrece elegir', shouldOfferAgentChoice([available('a'), missing('b')]) === false);
check('dos disponibles: se ofrece elegir', shouldOfferAgentChoice([available('a'), available('b')]) === true);
check('ninguna: no se ofrece elegir', shouldOfferAgentChoice([]) === false);

{
  const even = (item) => (typeof item === 'number' && item % 2 === 0 ? item : null);
  check('asArrayFiltered descarta solo lo que no pasa', sameShape(asArrayFiltered([1, 2, 'x', 4], even), [2, 4]));
  check('asArrayFiltered de algo que no es array es null', asArrayFiltered({ length: 0 }, even) === null);
}

check(
  'toda CLI con adaptador es tambien una CLI de la memoria',
  AGENT_IDS.every((id) => MEMORY_AGENT_IDS.includes(id)),
  AGENT_IDS.join(','),
);

// ---------------------------------------------------------------------------
// 6. Parsers de shared: el descriptor de una pestana (paso 4)
// ---------------------------------------------------------------------------

{
  const { parseTerminalDescriptor, parseServerMessage } = shared;
  const descriptor = (overrides = {}) => ({
    terminalId: 't1', kind: 'agent', cwd: 'D:\\p', sessionId: 's1', label: '',
    resumed: false, createdAt: 1, alive: true, exitCode: null, sleeping: false,
    ...overrides,
  });

  check('descriptor sin agent, pestana de agente: es de claude-code (servidor anterior)',
    parseTerminalDescriptor(descriptor())?.agent === 'claude-code');
  check('descriptor sin agent ni kind: pestana de claude-code',
    parseTerminalDescriptor(descriptor({ kind: undefined }))?.agent === 'claude-code');
  check('descriptor sin agent, consola: null',
    (() => { const parsed = parseTerminalDescriptor(descriptor({ kind: 'shell', sessionId: '' })); return parsed !== null && parsed.agent === null; })());
  check('una consola no tiene agente aunque el campo diga uno',
    parseTerminalDescriptor(descriptor({ kind: 'shell', sessionId: '', agent: 'claude-code' }))?.agent === null);
  check('descriptor con agent valido lo conserva',
    parseTerminalDescriptor(descriptor({ agent: 'claude-code' }))?.agent === 'claude-code');
  check('descriptor de agente con una CLI desconocida se descarta',
    parseTerminalDescriptor(descriptor({ agent: 'nope' })) === null);
  check('descriptor sin launchedAt (servidor anterior): null; con el, lo conserva; uno que no es numero, null',
    parseTerminalDescriptor(descriptor())?.launchedAt === null &&
      parseTerminalDescriptor(descriptor({ launchedAt: 1_700 }))?.launchedAt === 1_700 &&
      parseTerminalDescriptor(descriptor({ launchedAt: 'ayer' }))?.launchedAt === null);
  check('descriptor de agente con agent null se descarta',
    parseTerminalDescriptor(descriptor({ agent: null })) === null);

  const list = parseServerMessage(JSON.stringify({
    type: 'terminal.list',
    terminals: [descriptor(), descriptor({ terminalId: 't2', agent: 'nope' }), descriptor({ terminalId: 't3', kind: 'shell', sessionId: '' })],
    order: ['t1', 't2', 't3'],
  }));
  check('terminal.list con un descriptor que no se entiende conserva los demas',
    list?.type === 'terminal.list' && list.terminals.map((t) => t.terminalId).join(',') === 't1,t3',
    JSON.stringify(list?.terminals?.map((t) => t.terminalId)));
  check('terminal.list sin lista sigue siendo invalido',
    parseServerMessage(JSON.stringify({ type: 'terminal.list', terminals: 'x', order: [] })) === null);
}

// ---------------------------------------------------------------------------
// 6. Parsers de shared: sesion y proyecto (paso 5)
// ---------------------------------------------------------------------------

{
  const { parseSessionSummary, parseProjectSummary, parseServerMessage } = shared;
  const summary = (overrides = {}) => ({
    sessionId: 's1', title: 't', titleSource: 'ai', updatedAt: 1, sizeBytes: 2, ...overrides,
  });

  const bare = parseSessionSummary(summary());
  check('sesion sin agent ni cwd (servidor anterior): de claude-code, cwd vacio, no archivada',
    bare !== null && bare.agent === 'claude-code' && bare.cwd === '' && bare.archived === false, JSON.stringify(bare));
  const full = parseSessionSummary(summary({ agent: 'claude-code', cwd: 'D:\\p', archived: true }));
  check('sesion con agent y cwd los conserva',
    full?.agent === 'claude-code' && full.cwd === 'D:\\p' && full.archived === true, JSON.stringify(full));
  check('sesion de una CLI desconocida se descarta', parseSessionSummary(summary({ agent: 'nope' })) === null);

  const project = (overrides = {}) => ({
    key: 'd:\\p', fallbackName: '', cwd: 'D:\\p', cwdExists: true, sessions: [summary()], lastActivityAt: 1,
    ...overrides,
  });
  const withKey = parseProjectSummary(project({ fallbackName: 'x' }));
  check('proyecto con key la conserva, y su fallbackName', withKey?.key === 'd:\\p' && withKey.fallbackName === 'x');
  const legacy = parseProjectSummary(project({ key: undefined, fallbackName: undefined, slug: 'D--p' }));
  check('proyecto de un servidor anterior, solo con slug: key = slug y sin nombre de respaldo',
    legacy?.key === 'D--p' && legacy.fallbackName === '', JSON.stringify(legacy));
  const legacyNoCwd = parseProjectSummary(project({ key: undefined, fallbackName: undefined, slug: 'D--p', cwd: '' }));
  check('proyecto anterior sin cwd: el slug es el nombre de respaldo',
    legacyNoCwd?.key === 'D--p' && legacyNoCwd.fallbackName === 'D--p', JSON.stringify(legacyNoCwd));
  check('proyecto sin key ni slug se descarta', parseProjectSummary(project({ key: undefined })) === null);
  const mixed = parseProjectSummary(project({ sessions: [summary(), summary({ sessionId: 's2', agent: 'nope' })] }));
  check('una sesion que no se entiende no se lleva al proyecto',
    mixed !== null && mixed.sessions.map((s) => s.sessionId).join(',') === 's1', JSON.stringify(mixed));

  const projects = parseServerMessage(JSON.stringify({
    type: 'index.projects',
    projects: [project(), project({ key: undefined }), project({ key: 'd:\\q', cwd: 'D:\\q' })],
    replace: true,
  }));
  check('index.projects con un proyecto que no se entiende conserva los demas',
    projects?.type === 'index.projects' && projects.projects.map((p) => p.key).join(',') === 'd:\\p,d:\\q',
    JSON.stringify(projects?.projects?.map((p) => p.key)));
}

// ---------------------------------------------------------------------------
// 6. Parsers de shared: hello, actividad, error y terminal.open (paso 7)
// ---------------------------------------------------------------------------

{
  const { PROTOCOL_VERSION, parseServerMessage, parseClientMessage } = shared;
  // La 7 es la de la copia propia (hito 28); el `hello` de abajo es el de la 6, que no cambio.
  check('el protocolo es la version 8 (hito 34: los errores traen una clave, no una frase)', PROTOCOL_VERSION === 8, String(PROTOCOL_VERSION));
  check('el acuse de voz nativa confirma el estado de la terminal',
    sameShape(parseServerMessage(JSON.stringify({ type: 'agent.voice.status', terminalId: 't-voice', mode: 'live', active: true })),
      { type: 'agent.voice.status', terminalId: 't-voice', mode: 'live', active: true }));
  check('el acuse de voz dice cuando la CLI esta transcribiendo un dictado',
    sameShape(parseServerMessage(JSON.stringify({ type: 'agent.voice.status', terminalId: 't-voice', mode: 'dictation', active: false, transcribing: true })),
      { type: 'agent.voice.status', terminalId: 't-voice', mode: 'dictation', active: false, transcribing: true }));
  check('sin transcribing el acuse de voz es el de siempre',
    sameShape(parseServerMessage(JSON.stringify({ type: 'agent.voice.status', terminalId: 't-voice', mode: 'dictation', active: false })),
      { type: 'agent.voice.status', terminalId: 't-voice', mode: 'dictation', active: false }));
  check('el dictado terminado trae su texto y como termino, para el cuadro',
    sameShape(parseServerMessage(JSON.stringify({ type: 'agent.voice.text', terminalId: 't-voice', mode: 'dictation', outcome: 'text', text: 'hola mundo' })),
      { type: 'agent.voice.text', terminalId: 't-voice', mode: 'dictation', outcome: 'text', text: 'hola mundo' }) &&
    sameShape(parseServerMessage(JSON.stringify({ type: 'agent.voice.text', terminalId: 't-voice', mode: 'dictation', outcome: 'empty', text: '' })),
      { type: 'agent.voice.text', terminalId: 't-voice', mode: 'dictation', outcome: 'empty', text: '' }) &&
    parseServerMessage(JSON.stringify({ type: 'agent.voice.text', terminalId: 't-voice', mode: 'dictation', outcome: 'kept', text: '' }))?.outcome === 'kept');
  check('un dictado con un resultado, un texto o una terminal incorrectos se descarta',
    parseServerMessage(JSON.stringify({ type: 'agent.voice.text', terminalId: 't-voice', mode: 'dictation', outcome: 'otro', text: 'x' })) === null &&
    parseServerMessage(JSON.stringify({ type: 'agent.voice.text', terminalId: 't-voice', mode: 'dictation', outcome: 'text', text: 3 })) === null &&
    parseServerMessage(JSON.stringify({ type: 'agent.voice.text', terminalId: '', mode: 'dictation', outcome: 'text', text: 'x' })) === null &&
    parseServerMessage(JSON.stringify({ type: 'agent.voice.text', terminalId: 't-voice', mode: 'otro', outcome: 'text', text: 'x' })) === null);
  check('un acuse de voz con un estado o modo incorrecto se descarta',
    parseServerMessage(JSON.stringify({ type: 'agent.voice.status', terminalId: 't-voice', mode: 'dictation', active: 'yes' })) === null &&
    parseServerMessage(JSON.stringify({ type: 'agent.voice.status', terminalId: 't-voice', mode: 'unknown', active: false })) === null);

  const agentInfo = (overrides = {}) => ({
    id: 'claude-code', label: 'Claude Code', command: 'claude', available: true, version: '2.1.263',
    installUrl: 'https://example.com', missingMessage: null, capabilities: { plans: true },
    environmentNotice: null, ...overrides,
  });
  const helloBase = { type: 'hello', protocolVersion: 6, platform: 'win32', defaultCwd: 'D:\\p', shellName: 'PowerShell' };

  const hello = parseServerMessage(JSON.stringify({
    ...helloBase,
    agents: [agentInfo(), agentInfo({ id: 'nope', label: 'Otra' })],
    defaultAgent: 'claude-code',
  }));
  check('hello v6 con una CLI que no se conoce: queda la otra, y el resto del mensaje',
    hello?.type === 'hello' && hello.agents.length === 1 && hello.agents[0].id === 'claude-code' &&
    hello.defaultAgent === 'claude-code' && hello.platform === 'win32' && hello.defaultCwd === 'D:\\p' && hello.shellName === 'PowerShell',
    JSON.stringify(hello));
  check('hello v6: las capacidades de cada CLI pasan por su parser',
    hello?.agents[0].capabilities.plans === true && hello.agents[0].capabilities.resume === false);
  check('hello v6 ya no trae los campos sueltos de una CLI',
    hello !== null && !('cliAvailable' in hello) && !('transcriptMarkerStripped' in hello));

  const legacy = parseServerMessage(JSON.stringify({
    ...helloBase, protocolVersion: 5, cliAvailable: true, cliVersion: '1', cliMissingMessage: null, transcriptMarkerStripped: false,
  }));
  check('hello de un servidor anterior, sin agents: se lee igual, sin CLIs ni CLI por defecto',
    legacy?.type === 'hello' && legacy.agents.length === 0 && legacy.defaultAgent === null && legacy.platform === 'win32',
    JSON.stringify(legacy));
  const oddDefault = parseServerMessage(JSON.stringify({ ...helloBase, agents: 'x', defaultAgent: 'nope' }));
  check('hello con agents que no es lista y una CLI por defecto desconocida: lista vacia y null',
    oddDefault?.type === 'hello' && oddDefault.agents.length === 0 && oddDefault.defaultAgent === null, JSON.stringify(oddDefault));

  const unknownActivity = parseServerMessage(JSON.stringify({ type: 'terminal.activity', terminalId: 't1', activity: 'unknown' }));
  check('terminal.activity con unknown se parsea', unknownActivity?.type === 'terminal.activity' && unknownActivity.activity === 'unknown',
    JSON.stringify(unknownActivity));
  check('terminal.activity con un estado inventado sigue siendo invalido',
    parseServerMessage(JSON.stringify({ type: 'terminal.activity', terminalId: 't1', activity: 'dormida' })) === null);

  const unsupported = parseServerMessage(JSON.stringify({ type: 'error', code: 'agent-unsupported', text: { key: 'agentUnknown' }, requestId: 'r1' }));
  check('error agent-unsupported no cae a internal', unsupported?.type === 'error' && unsupported.code === 'agent-unsupported' && unsupported.requestId === 'r1',
    JSON.stringify(unsupported));
  check('un codigo que no se conoce si cae a internal',
    parseServerMessage(JSON.stringify({ type: 'error', code: 'otro-codigo', text: { key: 'agentUnknown' } }))?.code === 'internal');
  check('un error sin clave (un servidor anterior) no se lee',
    parseServerMessage(JSON.stringify({ type: 'error', code: 'internal', message: 'no' })) === null);

  const open = (extra) => parseClientMessage(JSON.stringify({ type: 'terminal.open', requestId: 'r', cwd: 'D:\\p', ...extra }));
  const withAgent = open({ agent: 'claude-code' });
  check('terminal.open con una CLI conocida la conserva',
    withAgent?.type === 'terminal.open' && withAgent.agent === 'claude-code' && withAgent.unsupportedAgent === undefined, JSON.stringify(withAgent));
  const withUnknown = open({ agent: 'nope' });
  check('terminal.open con una CLI desconocida no la ignora: la anota para rechazarla',
    withUnknown?.type === 'terminal.open' && withUnknown.agent === undefined && withUnknown.unsupportedAgent === 'nope', JSON.stringify(withUnknown));
  const withNumber = open({ agent: 5 });
  check('terminal.open con agent que no es texto tambien se rechaza', withNumber?.unsupportedAgent === '5', JSON.stringify(withNumber));
  const bare = open({});
  const withNull = open({ agent: null });
  check('terminal.open sin agent, o con null, deja decidir al servidor',
    bare !== null && bare.agent === undefined && bare.unsupportedAgent === undefined &&
    withNull !== null && withNull.agent === undefined && withNull.unsupportedAgent === undefined);
  check('un cliente que manda unsupportedAgent no lo cuela: lo pone solo el parser',
    open({ unsupportedAgent: 'x' })?.unsupportedAgent === undefined);

  // 21-11-2026: "Pedirle a <CLI> que lo configure" abre la pestana con un pedido (`prompt`).
  const { OPEN_PROMPT_MAX_CHARS } = shared;
  const withPrompt = open({ agent: 'claude-code', prompt: 'Configura la status line' });
  check('terminal.open con prompt lo conserva tal cual',
    withPrompt?.prompt === 'Configura la status line' && withPrompt.agent === 'claude-code', JSON.stringify(withPrompt));
  check('terminal.open: un prompt vacio, en blanco o que no es texto no viaja',
    open({ prompt: '' })?.prompt === undefined && open({ prompt: '  \n ' })?.prompt === undefined && open({ prompt: 5 })?.prompt === undefined);
  check('terminal.open: una consola no lleva prompt (no hay agente que lo lea)',
    open({ kind: 'shell', prompt: 'dir' })?.prompt === undefined);
  check('terminal.open: el prompt se recorta al tope',
    open({ prompt: 'x'.repeat(OPEN_PROMPT_MAX_CHARS + 50) })?.prompt?.length === OPEN_PROMPT_MAX_CHARS);
  {
    const socketSource = await (await import('node:fs/promises')).readFile(new URL('../src/terminal-socket.ts', import.meta.url), 'utf8');
    const openCase = socketSource.match(/case 'terminal\.open':[\s\S]*?\r?\n {8}\/\*/)?.[0] ?? '';
    const helper = socketSource.match(/const deliverOpenPrompt = async[\s\S]*?\r?\n {2}\};/)?.[0] ?? '';
    check('terminal.open manda el prompt despues de terminal.opened y solo a una pestana de agente',
      /send\(socket, \{\s*type: 'terminal\.opened'[\s\S]*?\}\);\s*if \(message\.prompt !== undefined && descriptor\.kind === 'agent'\) \{\s*await deliverOpenPrompt\(/.test(openCase),
      openCase.slice(0, 200));
    check('el pedido de una pestana nueva: sin aviso de "lista" queda en el cuadro; si no, espera a la CLI y lo que no sale vuelve al cuadro',
      /readySignal !== true\) \{\s*send\(socket, \{\s*type: 'composer\.prefill'/.test(helper) && helper.includes('deliverWhenReady(deliverDeps') &&
      helper.includes('prefillReasonFor(delivered)') && /catch \(error\) \{[\s\S]*?composer\.prefill/.test(helper),
      helper.slice(0, 200));
  }

  // --- Hito 29: continuar en otra CLI (paso 1). Sin subir la version (D24). ---
  const { SERVER_ERROR_CODES } = shared;
  const cont = (extra) => parseClientMessage(JSON.stringify({
    type: 'session.continue', requestId: 'r9', agent: 'opencode', sessionId: 'ses_abc', target: 'claude-code', ...extra,
  }));
  const plainContinue = cont({});
  check('29 session.continue con destino conocido se lee entero, sin unsupportedAgent',
    sameShape(plainContinue, { type: 'session.continue', requestId: 'r9', agent: 'opencode', sessionId: 'ses_abc', target: 'claude-code' }),
    JSON.stringify(plainContinue));
  const otherTarget = cont({ target: 'otra' });
  check('29 session.continue con target desconocido: target null y unsupportedAgent tal cual',
    otherTarget?.type === 'session.continue' && otherTarget.target === null && otherTarget.unsupportedAgent === 'otra', JSON.stringify(otherTarget));
  check('29 session.continue con target que no es texto tambien se anota', cont({ target: 7 })?.unsupportedAgent === '7');
  check('29 session.continue sin target, o con null, no es un mensaje',
    cont({ target: undefined }) === null && cont({ target: null }) === null);
  check('29 session.continue desde una fila importada de la copia: el origen se acepta',
    cont({ agent: 'gemini-cli' })?.agent === 'gemini-cli');
  check('29 session.continue con un origen desconocido, sin requestId o sin sessionId no es un mensaje',
    cont({ agent: 'nope' }) === null && cont({ requestId: '' }) === null && cont({ sessionId: '' }) === null);
  check('29 un cliente que manda unsupportedAgent con un destino conocido no lo cuela',
    cont({ unsupportedAgent: 'x' })?.unsupportedAgent === undefined);

  const continued = (extra) => parseServerMessage(JSON.stringify({
    type: 'session.continued', requestId: 'r9', terminalId: 't2',
    source: { agent: 'opencode', sessionId: 'ses_abc', title: 'Ajustar el importador' },
    includedTurns: 20, totalTurns: 57, totalTurnsIsMinimum: false, delivery: 'sending', ...extra,
  }));
  const fullContinued = continued({});
  check('29 session.continued completo se lee entero',
    sameShape(fullContinued, {
      type: 'session.continued', requestId: 'r9', terminalId: 't2',
      source: { agent: 'opencode', sessionId: 'ses_abc', title: 'Ajustar el importador' },
      includedTurns: 20, totalTurns: 57, totalTurnsIsMinimum: false, delivery: 'sending',
    }), JSON.stringify(fullContinued));
  check('29 session.continued: totalTurnsIsMinimum ausente es false; true se lee',
    continued({ totalTurnsIsMinimum: undefined })?.totalTurnsIsMinimum === false && continued({ totalTurnsIsMinimum: true })?.totalTurnsIsMinimum === true);
  check('29 session.continued con una entrega desconocida, cuentas negativas o de mas, o sin origen, no es un mensaje',
    continued({ delivery: 'api' }) === null && continued({ includedTurns: -1 }) === null && continued({ includedTurns: 1.5 }) === null &&
    continued({ includedTurns: 58 }) === null && continued({ source: null }) === null &&
    continued({ source: { agent: 'opencode', sessionId: 'ses_abc' } }) === null);
  check('29 session.continued con prefilled se lee', continued({ delivery: 'prefilled' })?.delivery === 'prefilled');

  const prefill = (extra) => parseServerMessage(JSON.stringify({ type: 'composer.prefill', terminalId: 't2', text: 'hola', reason: 'not-ready', ...extra }));
  check('29 composer.prefill con cada motivo conocido se lee',
    ['no-delivery', 'not-ready', 'send-failed'].every((reason) => sameShape(prefill({ reason }), { type: 'composer.prefill', terminalId: 't2', text: 'hola', reason })));
  check('29 composer.prefill con un motivo desconocido o ausente es null',
    prefill({ reason: 'porque-si' }) === null && prefill({ reason: undefined }) === null);
  check('29 composer.prefill sin texto o sin pestana es null', prefill({ text: '' }) === null && prefill({ terminalId: undefined }) === null);

  check('29 continue-failed es un codigo de error y no cae a internal',
    SERVER_ERROR_CODES.includes('continue-failed') &&
    parseServerMessage(JSON.stringify({ type: 'error', code: 'continue-failed', text: { key: 'continueFailed' }, requestId: 'r9' }))?.code === 'continue-failed');
}

// ---------------------------------------------------------------------------
// Lo que la cabecera dice de las CLIs, a partir de hello (paso 7)
// ---------------------------------------------------------------------------

{
  const { summarizeAgents } = await import('../../web/src/agent-summary.ts');
  const info = (overrides = {}) => ({
    id: 'claude-code', label: 'Claude Code', command: 'claude', available: true, version: '2.1.263',
    installUrl: 'u', missingMessage: null, capabilities: NO_CAPABILITIES, environmentNotice: null, ...overrides,
  });

  const before = summarizeAgents([], false);
  check('antes de hello: CLI disponible (arranque optimista), sin version, sin cartel, sin aviso',
    before.cliAvailable === true && before.cliVersion === null && before.cliMissingMessage === null && before.environmentNotice === null,
    JSON.stringify(before));

  const one = summarizeAgents([info()], true);
  check('una CLI instalada: su version tal cual, sin cartel',
    one.cliAvailable === true && one.cliVersion === '2.1.263' && one.cliMissingMessage === null, JSON.stringify(one));
  check('una CLI instalada sin version conocida: null, como antes',
    summarizeAgents([info({ version: null })], true).cliVersion === null);

  const raw = (text) => ({ key: 'raw', params: { text } });
  const absent = summarizeAgents([info({ available: false, version: null, missingMessage: raw('No se encontró "claude".') })], true);
  check('una CLI ausente: no disponible y su texto tal cual',
    absent.cliAvailable === false && absent.cliVersion === null && absent.cliMissingMessage === 'No se encontró "claude".',
    JSON.stringify(absent));

  const marker = summarizeAgents([info({ environmentNotice: 'child-session-marker' })], true);
  check('el aviso del marcador llega', marker.environmentNotice === 'child-session-marker');

  const two = summarizeAgents([info(), info({ label: 'Otra', version: null })], true);
  check('dos instaladas: cada version con su nombre', two.cliVersion === 'Claude Code 2.1.263 · Otra ?', String(two.cliVersion));
  const oneOfTwo = summarizeAgents([info({ available: false, missingMessage: raw('falta') }), info({ label: 'Otra', version: '1' })], true);
  check('una de dos instalada: sin cartel, y la version sin nombre',
    oneOfTwo.cliAvailable === true && oneOfTwo.cliMissingMessage === null && oneOfTwo.cliVersion === '1', JSON.stringify(oneOfTwo));
  // Hito 25 (A6): con ninguna instalada, el texto de la primera y las demas por
  // nombre. No las instrucciones de instalar cada una.
  const noneOfTwo = summarizeAgents([info({ available: false, missingMessage: raw('falta a') }), info({ label: 'Otra', available: false, missingMessage: raw('falta b') })], true);
  check('ninguna de dos: el texto de la primera y las demas por nombre', noneOfTwo.cliMissingMessage === 'falta a\nTambién funciona con: Otra', JSON.stringify(noneOfTwo));
  const empty = summarizeAgents([], true);
  check('hello sin CLIs: no disponible y sin texto que mostrar', empty.cliAvailable === false && empty.cliMissingMessage === null);

  // Un servidor de la version anterior que sigue corriendo (`pnpm dev` sin
  // reiniciar tras cambiar de rama) sirve esta pagina: su hello, pasado por el
  // parser de esta version, no trae CLIs. No puede quedar todo apagado y mudo.
  const { parseServerMessage, PROTOCOL_VERSION } = shared;
  const legacyHello = parseServerMessage(JSON.stringify({
    type: 'hello', protocolVersion: 5, platform: 'win32', defaultCwd: 'D:\\p', shellName: 'PowerShell',
    cliAvailable: true, cliVersion: '2.1.263', cliMissingMessage: null, transcriptMarkerStripped: false,
  }));
  const outdated = summarizeAgents(legacyHello.agents, true, legacyHello.protocolVersion);
  check('hello v5 de un servidor sin reiniciar: un cartel que pide reiniciarlo, no la app apagada en silencio',
    outdated.cliAvailable === false && typeof outdated.cliMissingMessage === 'string' &&
    /versión anterior/.test(outdated.cliMissingMessage) && /Reinícialo/.test(outdated.cliMissingMessage) &&
    outdated.cliMissingMessage.includes('protocolo 5') && outdated.cliVersion === null && outdated.environmentNotice === null,
    JSON.stringify(outdated));
  const outdatedWithAgents = summarizeAgents([info()], true, PROTOCOL_VERSION - 1);
  check('el cartel de servidor anterior gana aunque el hello traiga CLIs',
    outdatedWithAgents.cliAvailable === false && /versión anterior/.test(outdatedWithAgents.cliMissingMessage ?? ''),
    JSON.stringify(outdatedWithAgents));
  check('antes de hello la version no se mira: arranque optimista igual',
    summarizeAgents([], false, 0).cliAvailable === true && summarizeAgents([], false, 0).cliMissingMessage === null);
  const current = summarizeAgents([info()], true, PROTOCOL_VERSION);
  const newer = summarizeAgents([info()], true, PROTOCOL_VERSION + 1);
  check('hello de esta version: lo de siempre, sin cartel', sameShape(current, one), JSON.stringify(current));
  // Hito 34 (D11): la pagina quedo de antes y el servidor ya es el nuevo. Sus
  // errores tienen otra forma, y sin el cartel se perderian callados.
  check('hello de un servidor mas nuevo: un cartel que pide recargar con F5',
    newer.cliAvailable === false && /más nueva/.test(newer.cliMissingMessage ?? '') && /F5/.test(newer.cliMissingMessage ?? ''),
    JSON.stringify(newer));
}

// ---------------------------------------------------------------------------
// Utilidades para lo que sigue
// ---------------------------------------------------------------------------

const {
  EFFORT_OPTIONS,
  LAUNCH_PERMISSION_MODE,
  MODEL_OPTIONS,
  PERMISSION_MODE_CYCLE,
} = shared;
const { AgentRegistry, resolveAgentForOpen } = await import('../src/agents/registry.ts');
const { createClaudeCodeAdapter } = await import('../src/agents/claude-code/index.ts');
const { claudeCodeEnvironment } = await import('../src/agents/claude-code/environment.ts');
const { findSessionFile, sessionFilePath, sessionsRoot } = await import('../src/agents/claude-code/paths.ts');

/** Espera a que `condition()` sea verdad, con plazo. Nunca un sleep fijo. */
async function waitFor(condition, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return true;
}

const line = (o) => JSON.stringify(o) + '\n';
const userLine = (id, cwd, content) => line({
  type: 'user', uuid: id, timestamp: new Date().toISOString(), cwd,
  message: { role: 'user', content },
});
const assistantLine = (id, model, tokens) => line({
  type: 'assistant', uuid: id, timestamp: new Date().toISOString(),
  message: {
    role: 'assistant', model, content: [{ type: 'text', text: 'listo' }],
    usage: { input_tokens: tokens, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  },
});

// ---------------------------------------------------------------------------
// 3. El registro de adaptadores, con dos falsos
// ---------------------------------------------------------------------------

{
  let running = 0;
  let peak = 0;
  let releaseGate;
  const gate = new Promise((resolve) => { releaseGate = resolve; });
  const disposed = [];

  const fakeAdapter = (id, { found, strips, dir }) => ({
    id,
    label: id.toUpperCase(),
    command: id,
    installUrl: `https://example.com/${id}`,
    capabilities: NO_CAPABILITIES,
    async locate() {
      running += 1;
      peak = Math.max(peak, running);
      // Los dos tienen que estar adentro a la vez: si el registro los
      // localizara de a uno, el primero se queda esperando al segundo hasta
      // el plazo y `peak` nunca pasa de 1.
      if (running === 2) releaseGate();
      await Promise.race([gate, new Promise((resolve) => setTimeout(resolve, 1000))]);
      running -= 1;
      return found ? { resolvedPath: `/bin/${id}`, file: `/bin/${id}`, prefixArgs: [], version: `${id} 1.0` } : null;
    },
    missingMessage: () => ({ key: 'raw', params: { text: `falta ${id}` } }),
    launch: () => { throw new Error('no se lanza en el chequeo'); },
    environment(base) {
      const env = {};
      for (const [key, value] of Object.entries(base)) {
        if (value !== undefined && key !== strips) env[key] = value;
      }
      return { env, notice: null };
    },
    onSpawned: () => null,
    history: null,
    status: null,
    defaults: async () => null,
    protectedDirs: () => [dir, '/compartida'],
    dispose: () => disposed.push(id),
  });

  const registry = new AgentRegistry([
    fakeAdapter('fake-a', { found: false, strips: 'SOLO_A', dir: '/a' }),
    fakeAdapter('fake-b', { found: true, strips: 'SOLO_B', dir: '/b' }),
  ]);
  check('antes de localizar no hay ninguna disponible', registry.defaultAgent() === null && !registry.anyAvailable());
  await registry.locateAll();
  check('locateAll localiza en paralelo', peak === 2, `pico ${peak}`);
  check('defaultAgent es la primera disponible en orden de registro', registry.defaultAgent() === 'fake-b');
  check('anyAvailable con una instalada', registry.anyAvailable() === true);

  const listed = registry.list();
  check('list sigue el orden de registro', listed.map((a) => a.id).join(',') === 'fake-a,fake-b');
  check('missingMessage solo en la ausente',
    esText(listed[0].missingMessage) === 'falta fake-a' && listed[0].available === false &&
    listed[1].missingMessage === null && listed[1].available === true);
  check('version de la ubicacion, o null', listed[0].version === null && listed[1].version === 'fake-b 1.0');

  const env = registry.composedEnvironment({ SOLO_A: '1', SOLO_B: '2', PATH: 'x', VACIA: undefined });
  check('composedEnvironment aplica los filtros de todos', sameShape(env, { PATH: 'x' }), JSON.stringify(env));
  check('protectedDirs une las de todos sin repetir',
    sameShape([...registry.protectedDirs()].sort(), ['/a', '/b', '/compartida']));
  check('get de un id desconocido es null', registry.get('nope') === null);
  let threw = false;
  try { registry.adapter('nope'); } catch { threw = true; }
  check('adapter de un id desconocido lanza', threw);
  registry.disposeAll();
  check('disposeAll suelta a todos', disposed.join(',') === 'fake-a,fake-b');

  const none = new AgentRegistry([fakeAdapter('fake-c', { found: false, strips: 'X', dir: '/c' })]);
  releaseGate();
  await none.locateAll();
  check('ninguna disponible: defaultAgent null y anyAvailable false', none.defaultAgent() === null && none.anyAvailable() === false);

  let duplicated = false;
  try {
    new AgentRegistry([fakeAdapter('fake-d', { found: true, strips: 'X', dir: '/d' }), fakeAdapter('fake-d', { found: true, strips: 'X', dir: '/d' })]);
  } catch { duplicated = true; }
  check('un id registrado dos veces no se acepta', duplicated);
}

// ---------------------------------------------------------------------------
// 4. El adaptador de claude-code
// ---------------------------------------------------------------------------

const adapter = createClaudeCodeAdapter({
  locate: async () => ({ resolvedPath: 'C:\\claude\\claude.exe', file: 'C:\\claude\\claude.exe', prefixArgs: [], version: '2.1.319' }),
});
await adapter.locate();
{
  // Copia literal: si alguien apaga una capacidad, esto falla aunque la
  // pantalla no tenga tests.
  const expected = {
    sessionIdAtLaunch: true,
    resume: true,
    statusSource: true,
    readySignal: true,
    permissionCycle: { modes: PERMISSION_MODE_CYCLE, launchMode: LAUNCH_PERMISSION_MODE, keyLabel: 'shift+tab', approvesPendingOnCycle: false },
    codexPermissions: false,
    models: MODEL_OPTIONS,
    efforts: EFFORT_OPTIONS,
    questionCards: true,
    imagesByPath: 'at-quoted',
    fileMentions: 'at',
    rewind: true,
    contextWindowSource: 'usage-with-variants',
    plans: true,
    waitingBlocksSubmit: false,
    forceSend: true,
    editQueue: true,
    scheduledSend: true,
    codexNativeQueue: false,
    moveToWorktree: true,
    readOnlyLaunch: { mode: 'plan', guard: 'cli' },
    nativeVoice: { defaultMode: 'dictation', modes: [{ mode: 'dictation', control: 'claude-hold-space' }] },
  };
  check('capacidades de claude-code iguales al literal', sameShape(adapter.capabilities, expected), JSON.stringify(adapter.capabilities));
  check('el ciclo declarado es el que usa el servidor', sameShape([...adapter.capabilities.permissionCycle.modes], [...PERMISSION_MODE_CYCLE]));
  check('las capacidades sobreviven al viaje por la red',
    sameShape(parseAgentCapabilities(JSON.parse(JSON.stringify(adapter.capabilities))), expected));
  // El envio: una sola pieza con el Enter adentro, como siempre (hito 25, A2).
  // Desde el 28-10-2026, con la tecla que aparta lo escrito en su caja (§5.3.1).
  // Y desde el Hito 67, con la cita de una respuesta en su propio pegado (§6.42):
  // sin cita, el mensaje sale byte por byte como antes (`check-composer-input`).
  const { draftStash, ...inputRest } = adapter.input;
  check('envio de claude-code igual al literal',
    sameShape(inputRest, { imageReference: 'at-quoted', pieceGapMs: 0, pasteMarkers: true, enterSeparately: false, interruptPresses: 1, transcriptReference: 'at-quoted', quoteApart: true }),
    JSON.stringify(adapter.input));
  check('y la tecla que aparta lo escrito en su caja es Ctrl+S (§5.3.1)',
    draftStash?.key === '\u0013' && typeof draftStash?.readBox === 'function', JSON.stringify(draftStash));
  check('id, comando y etiqueta', adapter.id === 'claude-code' && adapter.command === 'claude' && adapter.label === 'Claude Code');
  check('AGENT_IDS nombra al adaptador', AGENT_IDS.includes(adapter.id));

  // El de antes, con sus tildes y en tuteo (§6.23).
  const missingToday =
    'No se encontró el comando "claude" en el PATH. ' +
    'Agent Workbench usa la CLI que ya tengas instalada: no la incluye ni la descarga. ' +
    'Instálala desde https://docs.claude.com/en/docs/claude-code/setup y vuelve a arrancar.';
  check('missingMessage igual, byte por byte, al de antes', esText(adapter.missingMessage()) === missingToday, esText(adapter.missingMessage()));

  const location = { resolvedPath: '/bin/claude', file: '/bin/claude', prefixArgs: [], version: '2.1.263' };
  const fresh = adapter.launch({ location, cwd: '/p', resumeSessionId: null, proposedSessionId: 'nuevo' });
  check('sesion nueva: --permission-mode auto y --session-id propuesto',
    fresh.file === '/bin/claude' && sameShape(fresh.args, ['--permission-mode', 'auto', '--session-id', 'nuevo']),
    JSON.stringify(fresh.args));
  check('sesion nueva: el id es conocido y es el propuesto', sameShape(fresh.session, { kind: 'known', sessionId: 'nuevo' }));

  const resumed = adapter.launch({ location, cwd: '/p', resumeSessionId: 'viejo', proposedSessionId: 'nuevo' });
  check('reanudar: --resume con el id existente',
    sameShape(resumed.args, ['--permission-mode', 'auto', '--resume', 'viejo']), JSON.stringify(resumed.args));
  check('reanudar: el id es el reanudado', sameShape(resumed.session, { kind: 'known', sessionId: 'viejo' }));

  const shim = adapter.launch({
    location: { resolvedPath: 'C:\\x.cmd', file: 'cmd.exe', prefixArgs: ['/c', 'x.cmd'], version: null },
    cwd: '/p', resumeSessionId: null, proposedSessionId: 'nuevo',
  });
  check('con un shim, los argumentos del interprete van primero',
    shim.file === 'cmd.exe' && sameShape(shim.args.slice(0, 2), ['/c', 'x.cmd']), JSON.stringify(shim.args));
  const modeIndex = fresh.args.indexOf('--permission-mode');
  check('el modo de arranque y el punto de partida del ciclo son el mismo valor',
    adapter.capabilities.permissionCycle.launchMode === LAUNCH_PERMISSION_MODE &&
    fresh.args[modeIndex + 1] === LAUNCH_PERMISSION_MODE);

  const context = (resumedFlag, onDone = () => undefined) => ({
    terminalId: 't', sessionId: 's', cwd: '/p', resumed: resumedFlag, pid: 1, launchedAt: Date.now(),
    readOutput: () => '', write: () => true, onDone, reportSessionId: () => undefined,
  });
  check('una sesion nueva no arranca el contestador del dialogo', adapter.onSpawned(context(false)) === null);
  let outcome = null;
  const hook = adapter.onSpawned(context(true, (value) => { outcome = value; }));
  // Sin `onInput`: es lo que hace que el registro lo cancele en cuanto alguien escribe.
  check('una reanudacion si lo arranca, como un gancho que solo se cancela',
    typeof hook?.cancel === 'function' && hook.onExit === undefined && hook.onSubmitted === undefined &&
    hook.onInput === undefined);
  hook?.cancel();
  check('y se puede cancelar', outcome === 'cancelled', String(outcome));

  check('protectedDirs es la carpeta de la CLI del home', sameShape(adapter.protectedDirs(), [path.join(home, '.claude')]),
    JSON.stringify(adapter.protectedDirs()));
}

// ---------------------------------------------------------------------------
// 5. El entorno
// ---------------------------------------------------------------------------

{
  const base = { PATH: 'p', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_OTRA: 'x', ANTHROPIC_API_KEY: 'k', VACIA: undefined };
  const withMarker = claudeCodeEnvironment(base);
  check('el marcador se quita y se avisa',
    !('CLAUDE_CODE_CHILD_SESSION' in withMarker.env) && withMarker.notice === 'child-session-marker');
  check('las demas CLAUDE_CODE_* pasan intactas', withMarker.env.CLAUDE_CODE_OTRA === 'x');
  check('una credencial que ya estaba queda igual, no se toca', withMarker.env.ANTHROPIC_API_KEY === 'k');
  check('ninguna clave nueva', Object.keys(withMarker.env).every((key) => key in base), Object.keys(withMarker.env).join(','));
  check('un valor undefined no pasa', !('VACIA' in withMarker.env));

  const clean = claudeCodeEnvironment({ PATH: 'p' });
  check('sin el marcador no hay aviso', clean.notice === null);
  check('una credencial ausente no aparece', sameShape(clean.env, { PATH: 'p' }), JSON.stringify(clean.env));
  check('el adaptador usa ese mismo entorno', sameShape(adapter.environment(base), withMarker));

  // La consola del pie no es de ninguna CLI y aun asi no hereda el marcador:
  // un `claude` lanzado a mano desde ahi tiene que guardar su historial. Desde
  // el hito 25 las pestanas usan el mismo entorno (C22).
  const { createAgentRegistry } = await import('../src/agents/registry.ts');
  const appRegistry = createAgentRegistry();
  const consoleEnv = appRegistry.composedEnvironment(base);
  check('la consola de la app no hereda el marcador y no gana nada',
    !('CLAUDE_CODE_CHILD_SESSION' in consoleEnv) && Object.keys(consoleEnv).every((key) => key in base) &&
    consoleEnv.PATH === 'p', JSON.stringify(consoleEnv));
  check('con las CLIs de la app registradas, el entorno compuesto es el de claude-code: las demas no quitan nada',
    sameShape(consoleEnv, withMarker.env), JSON.stringify(consoleEnv));

  /*
    09-12-2026 (§2.1): la pty declara que terminal es, `TERM=xterm-256color`, la
    unica variable que gana lo que se lanza en una pty. node-pty lo hace en macOS
    y Linux a partir de `name`; en Windows no, y con la app abierta fuera de
    Windows Terminal Claude Code dibujaba su caja con `>`: ningun lector la veia.
  */
  const { TERMINAL_TYPE, withTerminalType } = await import('../src/terminal-type.ts');
  const typed = withTerminalType(consoleEnv);
  check('T1 la pty declara TERM=xterm-256color aunque el servidor no lo tenga',
    !('TERM' in base) && typed.TERM === 'xterm-256color' && TERMINAL_TYPE === 'xterm-256color', JSON.stringify(typed));
  check('T2 y no gana ninguna otra variable, ni cambia las que hay',
    sameShape(Object.keys(typed).filter((key) => key !== 'TERM'), Object.keys(consoleEnv)) &&
    Object.entries(consoleEnv).every(([key, value]) => typed[key] === value), JSON.stringify(typed));
  check('T3 un TERM heredado se reemplaza, como hace node-pty en macOS y Linux',
    withTerminalType({ PATH: 'p', TERM: 'cygwin' }).TERM === 'xterm-256color');
  check('T4 el entorno que recibe no se toca', !('TERM' in consoleEnv), JSON.stringify(consoleEnv));
  // Este chequeo no carga node-pty: que la pty lance con ese entorno y ese nombre se mira en el fuente.
  const ptySource = await readFile(path.join(import.meta.dirname, '..', 'src', 'pty-session.ts'), 'utf8');
  check('T5 pty-session lanza con withTerminalType y con TERMINAL_TYPE de nombre',
    /\benv:\s*withTerminalType\(options\.env\)/.test(ptySource) && /\bname:\s*TERMINAL_TYPE\b/.test(ptySource) &&
    !/\benv:\s*options\.env\b/.test(ptySource));

  // Hito 29 (D18, §11.4): como nombra cada CLI el transcript de una continuacion.
  const registered = Object.fromEntries(AGENT_IDS.map((id) => [id, appRegistry.adapter(id).input.transcriptReference]));
  check('29 transcriptReference de cada adaptador: Claude Code con @, las demas entre comillas',
    sameShape(registered, { 'claude-code': 'at-quoted', codex: 'quoted-path', opencode: 'quoted-path', antigravity: 'quoted-path', pi: 'quoted-path' }),
    JSON.stringify(registered));
  // Hito 29, paso 5 (D12): OpenCode por `serve`, que publica su espera; con Claude Code no cambia nada.
  // Y Pi desde el hito 43: su dialogo de confianza aceptaria el Enter de un mensaje.
  const blocking = AGENT_IDS.filter((id) => appRegistry.adapter(id).capabilities.waitingBlocksSubmit !== false);
  check('waitingBlocksSubmit protege las preguntas de codex, opencode y pi',
    sameShape(blocking, ['codex', 'opencode', 'pi']) && appRegistry.adapter('opencode').capabilities.waitingBlocksSubmit === true, blocking.join(','));
  // 20-10-2026 (§12.14): la CLI cuyo dialogo de arranque se come lo escrito sin publicarlo. Las demas, como siempre.
  const startupDialogs = AGENT_IDS.filter((id) => appRegistry.adapter(id).input.startupDialog !== undefined);
  check('S1 startupDialog protege la confianza en codex y antigravity',
    sameShape(startupDialogs, ['codex', 'antigravity']), startupDialogs.join(','));
  /*
    Hito 45: forzar el envio, solo donde se midio una forma. La capacidad y la
    forma del adaptador dicen lo mismo, y la fuente de la cola es la medida.
  */
  const forcing = AGENT_IDS.filter((id) => appRegistry.adapter(id).capabilities.forceSend);
  check('45 forceSend: true para claude-code, antigravity y pi; false para codex y opencode',
    sameShape(forcing, ['claude-code', 'antigravity', 'pi']), forcing.join(','));
  check('45 la capacidad y la forma del adaptador coinciden',
    AGENT_IDS.every((id) => {
      const registered = appRegistry.adapter(id);
      return registered.capabilities.forceSend === ((registered.promptQueue?.forceSend ?? null) !== null);
    }));
  const queues = Object.fromEntries(AGENT_IDS.map((id) => [id, appRegistry.adapter(id).promptQueue ?? null]));
  check('45 de donde sale la cola: el historial en claude-code y opencode, la app en pi y antigravity, ninguna en codex',
    sameShape(queues, {
      'claude-code': { source: 'session', forceSend: 'ctrl-x-ctrl-s' },
      codex: null,
      opencode: { source: 'session', forceSend: null },
      antigravity: { source: 'app', forceSend: 'alt-m' },
      pi: { source: 'app', forceSend: 'interrupt-and-resend' },
    }), JSON.stringify(queues));
  /*
    §6.35.1: sacar la cola para editarla, solo donde se midio. Pi solo en
    Windows: fuera, su tecla es otra y no esta medida. La capacidad y el driver
    dicen lo mismo, y solo la tiene una CLI que hace cola.
  */
  const editing = AGENT_IDS.filter((id) => appRegistry.adapter(id).capabilities.editQueue);
  const expectedEditing = process.platform === 'win32' ? ['claude-code', 'antigravity', 'pi'] : ['claude-code', 'antigravity'];
  check('E2 editQueue: claude-code, antigravity y pi (en Windows); ni codex ni opencode',
    sameShape(editing, expectedEditing), editing.join(','));
  check('E2 la capacidad y el driver del adaptador coinciden, y solo en una CLI con cola',
    AGENT_IDS.every((id) => {
      const registered = appRegistry.adapter(id);
      const driver = registered.queueEdit !== undefined;
      // Pi fuera de Windows tiene el driver y no la capacidad: su tecla ahi no se midio.
      if (!registered.capabilities.editQueue) return !driver || (id === 'pi' && process.platform !== 'win32');
      return driver && registered.promptQueue !== undefined;
    }));
  // Hito 53 (§5.3.2): la sugerencia leida de la pantalla, solo donde se midio.
  const suggesting = AGENT_IDS.filter((id) => appRegistry.adapter(id).promptSuggestion !== undefined);
  check('53.1 promptSuggestion: solo claude-code', sameShape(suggesting, ['claude-code']), suggesting.join(','));
  // Y el foco de la pestana en vez del de su terminal: solo la CLI que sin foco no la pide.
  const byTab = AGENT_IDS.filter((id) => appRegistry.adapter(id).focusByTab === true);
  check('53.2 focusByTab: solo claude-code', sameShape(byTab, ['claude-code']), byTab.join(','));
  /*
    Hito 51: programar un mensaje donde la app sabe que la CLI esta lista
    (`readySignal`), si esta libre (`statusSource`) y si otro proceso tiene la
    conversacion (`status.isOpen`): Claude Code. Hito 52: tambien la que declara
    como se le manda sin esa senal (`scheduled`, por su pantalla o por su API):
    Codex, OpenCode y Pi; Antigravity, solo con su status line (aca no la tiene).
  */
  const scheduling = AGENT_IDS.filter((id) => appRegistry.adapter(id).capabilities.scheduledSend);
  check('51.2 scheduledSend: claude-code, codex, opencode y pi (antigravity sin status line, no)',
    sameShape(scheduling, ['claude-code', 'codex', 'opencode', 'pi']), scheduling.join(','));
  check('51.2 la que lo declara espera "lista" con su senal y dice si otro proceso tiene la conversacion, o declara como se le manda (52)',
    AGENT_IDS.every((id) => {
      const registered = appRegistry.adapter(id);
      if (!registered.capabilities.scheduledSend) return true;
      if (registered.scheduled !== undefined) return true;
      return registered.capabilities.readySignal && registered.capabilities.statusSource &&
        typeof registered.status?.isOpen === 'function';
    }));
  check('52.1 Claude Code sigue por su senal de "lista" (51): no declara `scheduled`',
    appRegistry.adapter('claude-code').scheduled === undefined);
  check('52.1 Codex, Pi y Antigravity por su pantalla; OpenCode por su API',
    appRegistry.adapter('codex').scheduled?.kind === 'screen' && appRegistry.adapter('pi').scheduled?.kind === 'screen' &&
    appRegistry.adapter('antigravity').scheduled?.kind === 'screen' && appRegistry.adapter('opencode').scheduled?.kind === 'api');
  /*
    Hito 63 (§6.6.1): la nota a una conversacion nueva sin senal de "lista", por
    la pantalla. La declara quien no tiene esa senal y sabe leer su pantalla: si
    no, el socket la mandaria por el camino de siempre, que no la escribe.
  */
  const firstSenders = AGENT_IDS.filter((id) => appRegistry.adapter(id).capabilities.firstMessageSend === true);
  check('63 firstMessageSend: codex y antigravity (sin status line tambien)', sameShape(firstSenders, ['codex', 'antigravity']), firstSenders.join(','));
  check('63 quien la declara no tiene readySignal y su pantalla se sabe leer',
    firstSenders.every((id) => {
      const registered = appRegistry.adapter(id);
      return !registered.capabilities.readySignal && registered.scheduled?.kind === 'screen' && typeof registered.scheduled.readyScreen === 'function';
    }));
  check('52.1 la que no publica su estado (Codex) dice el turno abierto de su historial',
    AGENT_IDS.every((id) => {
      const registered = appRegistry.adapter(id);
      return !registered.capabilities.scheduledSend || registered.status !== null || registered.id === 'codex';
    }));
  /*
    Hito 54: retomar desde otra carpeta del repo, medido con Claude Code (c19,
    c20). Hito 55, el 29-10-2026 (h55-medir): Codex con `resume -C .` y OpenCode
    por su `serve`; Pi la copia y Antigravity sigue trabajando en la principal.
  */
  const moving = AGENT_IDS.filter((id) => appRegistry.adapter(id).capabilities.moveToWorktree);
  check('55 moveToWorktree: claude-code, codex y opencode', sameShape(moving, ['claude-code', 'codex', 'opencode']), moving.join(','));
  check('54.2 Claude Code sigue el archivo sin reabrirlo (retarget); las demas, con un seguidor nuevo',
    typeof appRegistry.adapter('claude-code').history.follow({ cwd: home, sessionId: 'x' }).retarget === 'function');
  const movers = AGENT_IDS.filter((id) => appRegistry.adapter(id).sessionMove !== undefined);
  check('55 la conversacion la pasa la CLI (sessionMove) solo en OpenCode, y solo con la capacidad',
    sameShape(movers, ['opencode']) && movers.every((id) => appRegistry.adapter(id).capabilities.moveToWorktree), movers.join(','));
  check('55 la que se muda sin publicar su estado (Codex) dice el turno abierto de su historial: el candado lo mira',
    moving.every((id) => {
      const registered = appRegistry.adapter(id);
      return registered.status !== null || typeof registered.history.follow({ cwd: home, sessionId: 'x' }).hasOpenTurn === 'function';
    }));
  appRegistry.disposeAll();
}

// ---------------------------------------------------------------------------
// 49. El arranque en solo lectura de la pestana de revision
// ---------------------------------------------------------------------------

{
  const { createAgentRegistry } = await import('../src/agents/registry.ts');
  const appRegistry = createAgentRegistry();
  const declared = Object.fromEntries(AGENT_IDS.map((id) => [id, appRegistry.adapter(id).capabilities.readOnlyLaunch]));
  // Lo medido en el paso 0: Claude Code en plan, Codex en su sandbox, Antigravity en plan, Pi sin editar, OpenCode nada.
  check('49 el arranque en solo lectura de cada CLI, como se midio',
    sameShape(declared, {
      'claude-code': { mode: 'plan', guard: 'cli' },
      codex: { mode: null, guard: 'cli' },
      opencode: null,
      antigravity: { mode: 'plan', guard: 'cli' },
      pi: { mode: null, guard: 'tools' },
    }), JSON.stringify(declared));

  const location = { resolvedPath: '/bin/x', file: '/bin/x', prefixArgs: [], version: null };
  const uuid = '01a1578d-d037-7cf3-bbad-d4ff008299a2';
  // Un token que no es uuid: Antigravity no arma su log y no toca la temporal.
  const launch = (id, resumeSessionId, readOnly) =>
    appRegistry.adapter(id).launch({
      location, cwd: '/p', resumeSessionId, proposedSessionId: uuid, launchToken: 'sin-log',
      ...(readOnly === undefined ? {} : { readOnly }),
    });
  const args = (id, resumeSessionId, readOnly) => [...launch(id, resumeSessionId, readOnly).args];
  check('49 claude-code: la de revision arranca y reanuda en plan',
    sameShape(args('claude-code', null, true), ['--permission-mode', 'plan', '--session-id', uuid]) &&
      sameShape(args('claude-code', 'viejo', true), ['--permission-mode', 'plan', '--resume', 'viejo']),
    JSON.stringify(args('claude-code', null, true)));
  check('49 codex: la sandbox de solo lectura al abrir, y despues de `resume -C .` al reanudar',
    sameShape(args('codex', null, true), ['--sandbox', 'read-only']) &&
      sameShape(args('codex', uuid, true), ['resume', '-C', '.', '--sandbox', 'read-only', uuid]),
    JSON.stringify(args('codex', uuid, true)));
  check('49 antigravity: --mode plan en vez de accept-edits',
    sameShape(args('antigravity', null, true), ['--mode', 'plan']) && sameShape(args('antigravity', null), ['--mode', 'accept-edits']),
    JSON.stringify(args('antigravity', null, true)));
  check('49 pi: sin las herramientas de editar, al abrir y al reanudar (el mismo comando)',
    sameShape(args('pi', null, true), ['--tools', 'read,bash,grep,find,ls', '--session-id', uuid]) &&
      sameShape(args('pi', uuid, true), ['--tools', 'read,bash,grep,find,ls', '--session-id', uuid]),
    JSON.stringify(args('pi', null, true)));
  // Ninguno de estos argumentos lleva espacios ni comillas: pasan enteros por `cmd /c` (§3.1).
  const flat = ['claude-code', 'codex', 'antigravity', 'pi'].flatMap((id) => args(id, null, true));
  check('49 nada de lo que suma lleva espacios ni comillas', flat.every((arg) => !/[\s"]/.test(arg)), flat.join(' '));
  // Lo que declara la capacidad y lo que hace `launch` dicen lo mismo, y sin la marca todo arranca como antes.
  const synchronous = ['claude-code', 'codex', 'antigravity', 'pi'];
  check('49 una CLI cambia su arranque con readOnly si y solo si declara la capacidad',
    synchronous.every((id) => (JSON.stringify(args(id, null, true)) !== JSON.stringify(args(id, null))) === (declared[id] !== null)));
  check('49 readOnly false es lo mismo que no pasarlo',
    synchronous.every((id) => JSON.stringify(args(id, null, false)) === JSON.stringify(args(id, null))));

  const { launchModeFor } = shared;
  const claudeCaps = appRegistry.adapter('claude-code').capabilities;
  const agyCaps = appRegistry.adapter('antigravity').capabilities;
  check('49 launchModeFor: la de revision parte del modo de solo lectura, las demas del de siempre',
    launchModeFor(claudeCaps, true) === 'plan' && launchModeFor(claudeCaps, false) === 'auto' &&
      launchModeFor(agyCaps, true) === 'plan' && launchModeFor(agyCaps, false) === 'acceptEdits' &&
      launchModeFor(appRegistry.adapter('codex').capabilities, true) === null);
  check('49 un modo de solo lectura que no esta en el ciclo no se usa: queda el de siempre',
    launchModeFor({ permissionCycle: { ...claudeCaps.permissionCycle, modes: ['auto', 'default'] }, readOnlyLaunch: { mode: 'plan', guard: 'cli' } }, true) === 'auto');
  appRegistry.disposeAll();
}

// ---------------------------------------------------------------------------
// 60. El esfuerzo al abrir (§4.8.2)
// ---------------------------------------------------------------------------
//
// Lo que se rompe sin verse: una pestana que con el ajuste apagado ya no arranca
// byte por byte como antes, un nivel que llega a la linea de comandos sin ser
// uno de los de la CLI (con un shim `.cmd` pasa por `cmd /c`), una CLI anterior
// a la medida que recibe un argumento que no conoce y no arranca, y el combo que
// antes de la primera respuesta muestra la configuracion con la CLI en Maximo.

{
  const { readFile } = await import('node:fs/promises');
  const claudeModule = await import('../src/agents/claude-code/index.ts');
  const { claudeCapabilitiesForVersion, supportsClaudeNativeVoiceVersion } = claudeModule;
  const { launchEffortFor, isEffortLevel } = shared;
  const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
  check('60 claude-code declara los cinco niveles desde la 2.1.332, y no antes ni sin version',
    sameShape(claudeCapabilitiesForVersion('2.1.332 (Claude Code)').launchEfforts, levels) &&
      sameShape(claudeCapabilitiesForVersion('2.2.0').launchEfforts, levels) &&
      sameShape(claudeCapabilitiesForVersion('3.0.1').launchEfforts, levels) &&
      claudeCapabilitiesForVersion('2.1.331 (Claude Code)').launchEfforts === undefined &&
      claudeCapabilitiesForVersion('2.0.999').launchEfforts === undefined &&
      claudeCapabilitiesForVersion(null).launchEfforts === undefined &&
      claudeCapabilitiesForVersion('desconocida').launchEfforts === undefined);
  check('60 la voz sigue desde la 2.1.318 con el comparador nuevo',
    supportsClaudeNativeVoiceVersion('2.1.318') && !supportsClaudeNativeVoiceVersion('2.1.317') &&
      supportsClaudeNativeVoiceVersion('2.2.0') && supportsClaudeNativeVoiceVersion('v3.0.0') &&
      !supportsClaudeNativeVoiceVersion('1.9.999') && !supportsClaudeNativeVoiceVersion(null));
  const { createAgentRegistry } = await import('../src/agents/registry.ts');
  const appRegistry = createAgentRegistry();
  check('60 ninguna otra CLI lo declara, y NO_CAPABILITIES tampoco',
    AGENT_IDS.filter((id) => id !== 'claude-code').every((id) => appRegistry.adapter(id).capabilities.launchEfforts === undefined) &&
      NO_CAPABILITIES.launchEfforts === undefined);
  appRegistry.disposeAll();
  check('60 el parser: una lista buena pasa sin repetir; con un nivel que no tiene forma de nivel, vacia o que no es lista, no se ofrece',
    sameShape(parseAgentCapabilities({ launchEfforts: ['low', 'max', 'max'] }).launchEfforts, ['low', 'max']) &&
      parseAgentCapabilities({ launchEfforts: ['max', 'max&calc'] }).launchEfforts === undefined &&
      parseAgentCapabilities({ launchEfforts: [] }).launchEfforts === undefined &&
      parseAgentCapabilities({ launchEfforts: 'max' }).launchEfforts === undefined &&
      parseAgentCapabilities({}).launchEfforts === undefined);
  check('60 la forma de un nivel: solo minusculas, hasta 16',
    isEffortLevel('max') && isEffortLevel('xhigh') && !isEffortLevel('MAX') && !isEffortLevel('max&calc') &&
      !isEffortLevel('max calc') && !isEffortLevel('') && !isEffortLevel('a'.repeat(17)) && !isEffortLevel(5) && !isEffortLevel(null));
  const caps = { launchEfforts: levels };
  check('60 launchEffortFor: solo un nivel que la CLI declara ahora',
    launchEffortFor(caps, 'max') === 'max' && launchEffortFor(caps, 'minimal') === null && launchEffortFor(caps, 'max&calc') === null &&
      launchEffortFor(caps, null) === null && launchEffortFor(caps, undefined) === null &&
      launchEffortFor({}, 'max') === null && launchEffortFor({ launchEfforts: undefined }, 'max') === null);

  const measured = createClaudeCodeAdapter({
    locate: async () => ({ resolvedPath: 'C:\\claude\\claude.exe', file: 'C:\\claude\\claude.exe', prefixArgs: [], version: '2.1.332' }),
  });
  await measured.locate();
  const location = { resolvedPath: '/bin/claude', file: '/bin/claude', prefixArgs: [], version: '2.1.332' };
  const run = (target, over = {}) =>
    [...target.launch({ location, cwd: '/p', resumeSessionId: null, proposedSessionId: 'nuevo', launchToken: 't', ...over }).args];
  check('60 sin el ajuste, los argumentos son los de siempre: nueva, reanudar y revision',
    sameShape(run(measured), ['--permission-mode', 'auto', '--session-id', 'nuevo']) &&
      sameShape(run(measured, { resumeSessionId: 'viejo' }), ['--permission-mode', 'auto', '--resume', 'viejo']) &&
      sameShape(run(measured, { readOnly: true }), ['--permission-mode', 'plan', '--session-id', 'nuevo']),
    JSON.stringify(run(measured)));
  check('60 con Maximo: --effort max despues del modo y antes de la sesion, tambien al reanudar y en la de revision',
    sameShape(run(measured, { effort: 'max' }), ['--permission-mode', 'auto', '--effort', 'max', '--session-id', 'nuevo']) &&
      sameShape(run(measured, { effort: 'max', resumeSessionId: 'viejo' }), ['--permission-mode', 'auto', '--effort', 'max', '--resume', 'viejo']) &&
      sameShape(run(measured, { effort: 'low', readOnly: true }), ['--permission-mode', 'plan', '--effort', 'low', '--session-id', 'nuevo']),
    JSON.stringify(run(measured, { effort: 'max' })));
  const strays = ['maximo', 'max&calc', 'MAX', 'max calc', '', 'minimal'];
  check('60 un nivel que no es de la CLI nunca llega a la linea de comandos',
    strays.every((effort) => !run(measured, { effort }).includes('--effort')),
    JSON.stringify(strays.map((effort) => run(measured, { effort }))));
  check('60 con una CLI anterior a la 2.1.332, el adaptador tampoco lo pasa aunque se lo pidan',
    !run(adapter, { effort: 'max' }).includes('--effort'), JSON.stringify(run(adapter, { effort: 'max' })));
  const shimmed = [...measured.launch({
    location: { resolvedPath: 'C:\\x.cmd', file: 'cmd.exe', prefixArgs: ['/c', 'x.cmd'], version: '2.1.332' },
    cwd: '/p', resumeSessionId: null, proposedSessionId: 'nuevo', launchToken: 't', effort: 'max',
  }).args];
  check('60 con un shim: el interprete primero, y nada de lo que suma lleva espacios ni comillas',
    sameShape(shimmed, ['/c', 'x.cmd', '--permission-mode', 'auto', '--effort', 'max', '--session-id', 'nuevo']) &&
      shimmed.every((arg) => !/[\s"&|<>^]/.test(arg)), JSON.stringify(shimmed));
  measured.dispose();

  // El descriptor: el esfuerzo del proceso de ahora viaja, y uno sin forma de nivel no.
  const tab = { terminalId: 't', kind: 'agent', agent: 'claude-code', cwd: '/p', sessionId: 's', label: '', resumed: false, createdAt: 1, alive: true };
  check('60 el descriptor lleva el esfuerzo del arranque; ausente o sin forma de nivel es null',
    shared.parseTerminalDescriptor({ ...tab, launchEffort: 'max' })?.launchEffort === 'max' &&
      shared.parseTerminalDescriptor({ ...tab, launchEffort: 'max&calc' })?.launchEffort === null &&
      shared.parseTerminalDescriptor(tab)?.launchEffort === null);

  // El registro de terminales carga node-pty: se mira su fuente, como el resto de los chequeos.
  const registrySource = await readFile(new URL('../src/terminal-registry.ts', import.meta.url), 'utf8');
  const spawnBody = registrySource.match(/private async spawn\([\s\S]*?\r?\n {2}\}\r?\n/)?.[0] ?? '';
  check('60 spawn valida el nivel contra la CLI de ahora y lo pasa solo si sirve',
    /launchEffort = agent === null \? null : launchEffortFor\(adapter\.capabilities, this\.launchEffortOf\(agent\)\)/.test(spawnBody) &&
      /\.\.\.\(launchEffort !== null \? \{ effort: launchEffort \} : \{\}\)/.test(spawnBody));
  check('60 el descriptor lo anota al lanzar y lo vuelve a null cuando el proceso sale',
    /launchedAt,\s*\/\/[^\n]*\r?\n\s*launchEffort,/.test(spawnBody) && /launchedAt: null,\s*launchEffort: null,/.test(spawnBody));
  const indexSource = await readFile(new URL('../src/index.ts', import.meta.url), 'utf8');
  check('60 index.ts le pasa al registro lo que guardo Ajustes', /\(agent\) => settings\.get\(\)\.agents\.launchEffort\[agent\] \?\? null/.test(indexSource));

  // El combo: lo observado, despues el arranque, despues la configuracion.
  const { effortShown } = await import('../../web/src/agent-ui.ts');
  check('60 el combo: lo observado gana al arranque, y el arranque a la configuracion',
    effortShown('high', 'max', 'xhigh') === 'high' && effortShown(null, 'max', 'xhigh') === 'max' &&
      effortShown(null, null, 'xhigh') === 'xhigh' && effortShown(null, undefined, 'xhigh') === 'xhigh' && effortShown(null, null, null) === null);
  const appSource = await readFile(new URL('../../web/src/App.tsx', import.meta.url), 'utf8');
  check('60 App muestra el del arranque de la pestana activa antes de la primera respuesta',
    /effortShown\(observedEffort, activeTerminal\?\.launchEffort, conversation\.defaults\.effort\)/.test(appSource) &&
      /effortProvisional = observedEffort === null && currentEffort !== null/.test(appSource));
}

// ---------------------------------------------------------------------------
// 61. El modelo al abrir (§4.8.3)
// ---------------------------------------------------------------------------
//
// Lo que se rompe sin verse: una pestana que con el ajuste apagado ya no arranca
// byte por byte como antes, un alias que llega a la linea de comandos sin ser
// uno de los de la CLI (con un shim `.cmd` pasa por `cmd /c`), una CLI anterior
// a la medida que recibe un modelo, una conversacion que se reanuda con el
// modelo de Ajustes y pierde el que el usuario eligio en el combo (M9 a M11), y
// el combo que antes de la primera respuesta muestra la configuracion con la
// CLI en otro modelo.

{
  const { readFile } = await import('node:fs/promises');
  const claudeModule = await import('../src/agents/claude-code/index.ts');
  const { claudeCapabilitiesForVersion, CLAUDE_CODE_LAUNCH_MODELS } = claudeModule;
  const { launchModelFor, isModelAlias, MODEL_OPTIONS } = shared;
  const aliases = ['opus', 'opus[1m]', 'sonnet', 'sonnet[1m]', 'haiku', 'fable', 'fable[1m]'];
  check('61 los alias son los del combo sin "Por defecto", y haiku[1m], que no existe (M6), no esta',
    sameShape(CLAUDE_CODE_LAUNCH_MODELS, aliases) &&
      sameShape(CLAUDE_CODE_LAUNCH_MODELS, MODEL_OPTIONS.filter((option) => option.value !== 'default').map((option) => option.value)),
    JSON.stringify(CLAUDE_CODE_LAUNCH_MODELS));
  check('61 claude-code los declara desde la 2.1.335, y no antes ni sin version',
    sameShape(claudeCapabilitiesForVersion('2.1.335 (Claude Code)').launchModels, aliases) &&
      sameShape(claudeCapabilitiesForVersion('2.2.0').launchModels, aliases) &&
      claudeCapabilitiesForVersion('2.1.334 (Claude Code)').launchModels === undefined &&
      claudeCapabilitiesForVersion('2.1.332').launchModels === undefined &&
      claudeCapabilitiesForVersion(null).launchModels === undefined &&
      claudeCapabilitiesForVersion('desconocida').launchModels === undefined);
  check('61 el esfuerzo al abrir no depende de esto: sigue desde la 2.1.332',
    claudeCapabilitiesForVersion('2.1.334').launchEfforts !== undefined);
  const { createAgentRegistry } = await import('../src/agents/registry.ts');
  const appRegistry = createAgentRegistry();
  check('61 ninguna otra CLI lo declara, y NO_CAPABILITIES tampoco',
    AGENT_IDS.filter((id) => id !== 'claude-code').every((id) => appRegistry.adapter(id).capabilities.launchModels === undefined) &&
      NO_CAPABILITIES.launchModels === undefined);
  appRegistry.disposeAll();
  check('61 el parser: una lista buena pasa sin repetir; con un alias sin forma de alias, vacia o que no es lista, no se ofrece',
    sameShape(parseAgentCapabilities({ launchModels: ['opus[1m]', 'fable', 'fable'] }).launchModels, ['opus[1m]', 'fable']) &&
      parseAgentCapabilities({ launchModels: ['opus', 'opus&calc'] }).launchModels === undefined &&
      parseAgentCapabilities({ launchModels: [] }).launchModels === undefined &&
      parseAgentCapabilities({ launchModels: 'opus' }).launchModels === undefined &&
      parseAgentCapabilities({}).launchModels === undefined);
  check('61 la forma de un alias: minusculas, digitos, punto y guion, con [1m] solo al final, hasta 32',
    isModelAlias('opus') && isModelAlias('opus[1m]') && isModelAlias('fable[1m]') && isModelAlias('claude-opus-5-5') &&
      isModelAlias('sonnet-5.5') && isModelAlias('a'.repeat(32)) &&
      !isModelAlias('Opus') && !isModelAlias('opus[1M]') && !isModelAlias('opus[2m]') && !isModelAlias('opus[1m][1m]') &&
      !isModelAlias('[1m]') && !isModelAlias('-opus') && !isModelAlias('opus&calc') && !isModelAlias('opus calc') &&
      !isModelAlias('opus"') && !isModelAlias('opus%PATH%') && !isModelAlias('') && !isModelAlias('a'.repeat(33)) &&
      !isModelAlias(5) && !isModelAlias(null));
  const caps = { launchModels: aliases };
  check('61 launchModelFor: solo un alias que la CLI declara ahora',
    launchModelFor(caps, 'opus[1m]') === 'opus[1m]' && launchModelFor(caps, 'haiku[1m]') === null &&
      launchModelFor(caps, 'opus&calc') === null && launchModelFor(caps, 'claude-opus-5-5') === null &&
      launchModelFor(caps, null) === null && launchModelFor(caps, undefined) === null &&
      launchModelFor({}, 'opus') === null && launchModelFor({ launchModels: undefined }, 'opus') === null);

  const locateAt = (version) => async () => ({ resolvedPath: 'C:\\claude\\claude.exe', file: 'C:\\claude\\claude.exe', prefixArgs: [], version });
  const measured = createClaudeCodeAdapter({ locate: locateAt('2.1.335') });
  await measured.locate();
  const location = { resolvedPath: '/bin/claude', file: '/bin/claude', prefixArgs: [], version: '2.1.335' };
  const run = (target, over = {}) =>
    [...target.launch({ location, cwd: '/p', resumeSessionId: null, proposedSessionId: 'nuevo', launchToken: 't', ...over }).args];
  check('61 sin el ajuste, los argumentos son los de siempre: nueva, reanudar y revision',
    sameShape(run(measured), ['--permission-mode', 'auto', '--session-id', 'nuevo']) &&
      sameShape(run(measured, { resumeSessionId: 'viejo' }), ['--permission-mode', 'auto', '--resume', 'viejo']) &&
      sameShape(run(measured, { readOnly: true }), ['--permission-mode', 'plan', '--session-id', 'nuevo']),
    JSON.stringify(run(measured)));
  check('61 con un modelo: --model despues del modo y antes del esfuerzo y la sesion, tambien en la de revision',
    sameShape(run(measured, { model: 'opus[1m]' }), ['--permission-mode', 'auto', '--model', 'opus[1m]', '--session-id', 'nuevo']) &&
      sameShape(run(measured, { model: 'fable', effort: 'max' }), ['--permission-mode', 'auto', '--model', 'fable', '--effort', 'max', '--session-id', 'nuevo']) &&
      sameShape(run(measured, { model: 'haiku', readOnly: true }), ['--permission-mode', 'plan', '--model', 'haiku', '--session-id', 'nuevo']),
    JSON.stringify(run(measured, { model: 'fable', effort: 'max' })));
  const strays = ['opuss', 'haiku[1m]', 'opus&calc', 'OPUS', 'opus calc', '', 'default', 'claude-opus-5-5'];
  check('61 un alias que no es de la CLI nunca llega a la linea de comandos',
    strays.every((model) => !run(measured, { model }).includes('--model')),
    JSON.stringify(strays.map((model) => run(measured, { model }))));
  const older = createClaudeCodeAdapter({ locate: locateAt('2.1.334') });
  await older.locate();
  check('61 con una CLI anterior a la 2.1.335, el adaptador tampoco lo pasa aunque se lo pidan; el esfuerzo si',
    sameShape(run(older, { model: 'opus', effort: 'max' }), ['--permission-mode', 'auto', '--effort', 'max', '--session-id', 'nuevo']) &&
      !run(adapter, { model: 'opus' }).includes('--model'),
    JSON.stringify(run(older, { model: 'opus', effort: 'max' })));
  older.dispose();
  const shimmed = [...measured.launch({
    location: { resolvedPath: 'C:\\x.cmd', file: 'cmd.exe', prefixArgs: ['/c', 'x.cmd'], version: '2.1.335' },
    cwd: '/p', resumeSessionId: null, proposedSessionId: 'nuevo', launchToken: 't', model: 'opus[1m]', effort: 'max',
  }).args];
  check('61 con un shim: el interprete primero, y lo que suma no lleva nada que cmd interprete (los corchetes pasan, M8)',
    sameShape(shimmed, ['/c', 'x.cmd', '--permission-mode', 'auto', '--model', 'opus[1m]', '--effort', 'max', '--session-id', 'nuevo']) &&
      shimmed.every((arg) => !/[\s"&|<>^%!]/.test(arg)), JSON.stringify(shimmed));
  measured.dispose();

  // El descriptor: el modelo con que empezo la conversacion viaja, y uno sin forma de alias no.
  const tab = { terminalId: 't', kind: 'agent', agent: 'claude-code', cwd: '/p', sessionId: 's', label: '', resumed: false, createdAt: 1, alive: true };
  check('61 el descriptor lleva el modelo del arranque; ausente o sin forma de alias es null',
    shared.parseTerminalDescriptor({ ...tab, launchModel: 'opus[1m]' })?.launchModel === 'opus[1m]' &&
      shared.parseTerminalDescriptor({ ...tab, launchModel: 'opus&calc' })?.launchModel === null &&
      shared.parseTerminalDescriptor(tab)?.launchModel === null);

  // El registro de terminales carga node-pty: se mira su fuente, como en el 60.
  const registrySource = await readFile(new URL('../src/terminal-registry.ts', import.meta.url), 'utf8');
  const spawnBody = registrySource.match(/private async spawn\([\s\S]*?\r?\n {2}\}\r?\n/)?.[0] ?? '';
  check('61 spawn pide el modelo solo si la conversacion empieza, validado contra la CLI de ahora, y lo pasa solo si sirve',
    /launchModel =\s*agent === null \|\| options\.resume \? null : launchModelFor\(adapter\.capabilities, this\.launchModelOf\(agent\)\)/.test(spawnBody) &&
      /\.\.\.\(launchModel !== null \? \{ model: launchModel \} : \{\}\)/.test(spawnBody));
  check('61 el descriptor lo anota al lanzar y lo vuelve a null cuando el proceso sale',
    /launchEffort,\s*\/\/[^\n]*\r?\n\s*launchModel,/.test(spawnBody) && /launchEffort: null,\s*launchModel: null,/.test(spawnBody));
  const indexSource = await readFile(new URL('../src/index.ts', import.meta.url), 'utf8');
  check('61 index.ts le pasa al registro lo que guardo Ajustes', /\(agent\) => settings\.get\(\)\.agents\.launchModel\[agent\] \?\? null/.test(indexSource));
  const socketSource = await readFile(new URL('../src/terminal-socket.ts', import.meta.url), 'utf8');
  check('61 lo que el combo anuncia antes de la primera respuesta sale del modelo del arranque',
    /adapter\.defaults\(descriptor\.cwd, sessionModel, descriptor\.launchModel \?\? null\)/.test(socketSource));

  // El combo: lo observado, despues el arranque, despues la configuracion.
  const ui = await import('../../web/src/agent-ui.ts');
  check('61 el combo: lo observado gana al arranque, y el arranque a la configuracion',
    ui.modelShown('claude-sonnet-5-5', 'opus[1m]', 'fable') === 'claude-sonnet-5-5' && ui.modelShown(null, 'opus[1m]', 'fable') === 'opus[1m]' &&
      ui.modelShown(null, null, 'fable') === 'fable' && ui.modelShown(null, undefined, 'fable') === 'fable' && ui.modelShown(null, null, null) === null);
  check('61 el titulo: Claude Code avisa que guarda el modelo (M2) y no el esfuerzo',
    ui.savesModelChoiceFor('claude-code') === true && ui.savesEffortChoiceFor('claude-code') === false);
  const appSource = await readFile(new URL('../../web/src/App.tsx', import.meta.url), 'utf8');
  check('61 App muestra el del arranque de la pestana activa antes de la primera respuesta, y es provisional',
    /modelShown\(observedModel, activeTerminal\?\.launchModel, conversation\.defaults\.model\)/.test(appSource) &&
      /modelProvisional = observedModel === null && currentModel !== null/.test(appSource));
  check('61 y el titulo del combo dice con que empiezan las nuevas, solo si Ajustes eligio uno que la CLI declara',
    /launchModelFor\(activeCapabilities, appSettings\.status\?\.launchModel\[activeAgent\]\)/.test(appSource) &&
      /nextConversationsModel=\{nextConversationsModel\}/.test(appSource));

  // Los titulos, dibujados: el componente no usa hooks, y devuelve los dos combos, el del modelo primero.
  // Aca tsx compila el JSX con `React.createElement` (la configuracion del servidor no dice otra cosa):
  // se le presta el React de la web.
  const { createRequire } = await import('node:module');
  globalThis.React ??= createRequire(new URL('../../web/package.json', import.meta.url))('react');
  const { AgentControls, modelAliasLabel } = await import('../../web/src/AgentControls.tsx');
  const { t } = await import('../../web/src/i18n/index.ts');
  const opus1m = MODEL_OPTIONS.find((option) => option.value === 'opus[1m]');
  check('61 un alias se nombra como en la lista, y uno que no esta, crudo',
    modelAliasLabel('opus[1m]', MODEL_OPTIONS) === shared.modelOptionLabel(opus1m) && modelAliasLabel('opus[1m]', MODEL_OPTIONS).includes('1M') &&
      modelAliasLabel('opuss', MODEL_OPTIONS) === 'opuss' && modelAliasLabel('opus', null) === 'opus');
  const used = 'claude-opus-5-5[1m]';
  const launch = modelAliasLabel('opus[1m]', MODEL_OPTIONS);
  const combos = (props) =>
    AgentControls({ models: MODEL_OPTIONS, efforts: [{ value: 'high', label: 'Alto' }], model: used, effort: 'high', disabled: false, onCommand: () => undefined, ...props })
      .props.children;
  const modelTitle = (props) => combos(props)[0].props.title;
  const effortTitle = (props) => combos(props)[1].props.title;
  check('61 el titulo del combo de modelo: con el ajuste dice con que empiezan las nuevas, y si la CLI guarda lo elegido',
    modelTitle({ savesModel: true, nextConversationsModel: 'opus[1m]' }) === t('controls.model.inUseSavedLaunch', { model: used, launch }) &&
      modelTitle({ nextConversationsModel: 'opus[1m]' }) === t('controls.model.inUseLaunch', { model: used, launch }) &&
      modelTitle({ savesModel: true }) === t('controls.model.inUseSaved', { model: used }) &&
      modelTitle({}) === t('controls.model.inUse', { model: used }) &&
      modelTitle({ modelProvisional: true, nextConversationsModel: 'opus[1m]' }) === t('controls.model.provisional', { model: used }),
    JSON.stringify(modelTitle({ savesModel: true, nextConversationsModel: 'opus[1m]' })));
  check('61 el del esfuerzo sigue su propia marca: que la CLI guarde el modelo no lo cambia',
    effortTitle({ savesModel: true }) === t('controls.effort.inUse', { effort: 'high', command: '/effort' }) &&
      effortTitle({ savesEffort: true }) === t('controls.effort.inUseSaved', { effort: 'high', command: '/effort' }) &&
      effortTitle({ savesModel: true, nextConversationsModel: 'opus[1m]' }) === t('controls.effort.inUse', { effort: 'high', command: '/effort' }),
    JSON.stringify(effortTitle({ savesModel: true })));
}

// ---------------------------------------------------------------------------
// 2. Las pestanas guardadas (workspace.json)
// ---------------------------------------------------------------------------

{
  const { WorkspaceStore, persistableTabs } = await import('../src/workspace-store.ts');
  const { workspaceStatePath } = await import('../src/paths.ts');
  const { readFile } = await import('node:fs/promises');
  const statePath = workspaceStatePath();
  check('workspace.json cae dentro de la carpeta temporal', statePath.startsWith(root), statePath);
  await mkdir(path.dirname(statePath), { recursive: true });

  /** Copia literal del parser de la version 1 anterior al hito 24. */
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

  const quietly = async (run) => {
    const originalWarn = console.warn;
    const warnings = [];
    console.warn = (...args) => warnings.push(args.join(' '));
    try { return { value: await run(), warnings }; } finally { console.warn = originalWarn; }
  };

  const store = new WorkspaceStore();

  await writeFile(statePath, JSON.stringify({ version: 1, tabs: [{ cwd: 'D:\\p', sessionId: 's1', label: 'uno' }] }));
  const legacy = await store.load();
  check('un workspace.json de antes, sin agent, se lee como claude-code',
    sameShape(legacy.tabs, [{ agent: 'claude-code', cwd: 'D:\\p', sessionId: 's1', label: 'uno' }]), JSON.stringify(legacy.tabs));

  const tabs = [
    { agent: 'claude-code', cwd: 'D:\\p', sessionId: 's1', label: 'uno' },
    { agent: 'claude-code', cwd: '/q', sessionId: 's2', label: '' },
  ];
  store.save({ tabs, foreignTabs: [] });
  await store.flush();
  const written = JSON.parse(await readFile(statePath, 'utf8'));
  check('lo escrito sigue en version 1', written.version === 1, String(written.version));
  check('cada pestana escrita dice su CLI', written.tabs.every((tab) => tab.agent === 'claude-code'), JSON.stringify(written.tabs));
  check('ida y vuelta: save + flush + load', sameShape((await store.load()).tabs, tabs), JSON.stringify((await store.load()).tabs));
  check('el parser de la version anterior lee lo que escribe esta',
    sameShape(legacyParseState(JSON.stringify(written))?.tabs, tabs.map(({ agent, ...rest }) => rest)),
    JSON.stringify(legacyParseState(JSON.stringify(written))));

  await writeFile(statePath, JSON.stringify({
    version: 1,
    tabs: [
      { agent: 'claude-code', cwd: 'D:\\a', sessionId: 'sa', label: '' },
      { agent: 'nope', cwd: 'D:\\b', sessionId: 'sb', label: '' },
      { cwd: 'D:\\c', sessionId: 'sc', label: 'c' },
    ],
  }));
  const mixed = await quietly(() => store.load());
  check('una pestana de una CLI desconocida no se restaura y las demas quedan',
    mixed.value.tabs.map((tab) => `${tab.agent}:${tab.sessionId}`).join(',') === 'claude-code:sa,claude-code:sc',
    JSON.stringify(mixed.value.tabs));
  // Desde el hito 25 se conserva cruda en vez de perderse (D15).
  check('pero se conserva cruda, en su lugar',
    sameShape(mixed.value.foreignTabs, [{ position: 1, raw: { agent: 'nope', cwd: 'D:\\b', sessionId: 'sb', label: '' } }]),
    JSON.stringify(mixed.value.foreignTabs));
  check('y se avisa por consola', mixed.warnings.length === 1 && mixed.warnings[0].includes('D:\\b'), JSON.stringify(mixed.warnings));

  await writeFile(statePath, JSON.stringify({ version: 99, tabs }));
  check('una version desconocida arranca sin pestanas', sameShape(await store.load(), { tabs: [], foreignTabs: [] }));

  const descriptor = (overrides) => ({
    terminalId: 't', kind: 'agent', agent: 'claude-code', cwd: 'D:\\p', sessionId: 's', label: 'l',
    resumed: false, createdAt: 1, alive: true, exitCode: null, sleeping: false, ...overrides,
  });
  const persisted = persistableTabs([
    descriptor({ terminalId: 'a', sessionId: 'sa' }),
    descriptor({ terminalId: 'b', kind: 'shell', agent: null, sessionId: '' }),
    descriptor({ terminalId: 'c', agent: null, sessionId: 'sc' }),
    descriptor({ terminalId: 'd', sessionId: '' }),
    descriptor({ terminalId: 'e', sessionId: 'se', cwd: '/q', label: '' }),
  ]);
  check('persistableTabs guarda solo pestanas de una CLI con id de sesion, en orden',
    sameShape(persisted, [
      { agent: 'claude-code', cwd: 'D:\\p', sessionId: 'sa', label: 'l' },
      { agent: 'claude-code', cwd: '/q', sessionId: 'se', label: '' },
    ]), JSON.stringify(persisted));

  // Hito 49: la pestana de revision recuerda su marca; las de siempre se guardan como antes.
  const reviewed = persistableTabs([
    descriptor({ terminalId: 'r', sessionId: 'sr', review: true }),
    descriptor({ terminalId: 'n', sessionId: 'sn', review: false }),
  ]);
  check('49 persistableTabs: la marca solo en la de revision',
    sameShape(reviewed, [
      { agent: 'claude-code', cwd: 'D:\\p', sessionId: 'sr', label: 'l', review: true },
      { agent: 'claude-code', cwd: 'D:\\p', sessionId: 'sn', label: 'l' },
    ]), JSON.stringify(reviewed));
  const withReview = [
    { agent: 'claude-code', cwd: 'D:\\p.worktrees\\x', sessionId: 'r1', label: 'Revisión', review: true },
    { agent: 'codex', cwd: 'D:\\p.worktrees\\x', sessionId: 'r2', label: '', review: true },
    { agent: 'claude-code', cwd: 'D:\\p', sessionId: 'n1', label: '' },
  ];
  store.save({ tabs: withReview, foreignTabs: [] });
  await store.flush();
  const writtenReview = JSON.parse(await readFile(statePath, 'utf8'));
  check('49 ida y vuelta de una pestana de revision, de las dos listas', sameShape((await store.load()).tabs, withReview),
    JSON.stringify((await store.load()).tabs));
  check('49 la de siempre se escribe sin la marca', writtenReview.tabs.find((tab) => tab.sessionId === 'n1') !== undefined &&
    !('review' in writtenReview.tabs.find((tab) => tab.sessionId === 'n1')));
  // Lo que se acepto por escrito (§3.2.6): la build anterior la lee como una pestana mas y la despertaria en el modo de siempre.
  check('49 la build anterior la lee como una pestana mas, sin la marca',
    sameShape(legacyParseState(JSON.stringify(writtenReview))?.tabs, [
      { cwd: 'D:\\p.worktrees\\x', sessionId: 'r1', label: 'Revisión' },
      { cwd: 'D:\\p', sessionId: 'n1', label: '' },
    ]), JSON.stringify(legacyParseState(JSON.stringify(writtenReview))));
}

// ---------------------------------------------------------------------------
// 10. Que CLI usa una pestana nueva
// ---------------------------------------------------------------------------

{
  const base = {
    requested: undefined, cwd: 'D:\\Proyecto', resumeSessionId: undefined, sessionAgent: null,
    tabs: [], defaultAgent: 'fake-default', platform: 'win32',
  };
  const tab = (agent, cwd, kind = 'agent') => ({ kind, agent, cwd });
  const resolve = (overrides) => resolveAgentForOpen({ ...base, ...overrides });

  check('la CLI pedida gana', resolve({
    requested: 'fake-pedida', tabs: [tab('fake-tab', 'D:\\Proyecto')], resumeSessionId: 's', sessionAgent: 'fake-sesion',
  }) === 'fake-pedida');
  check('sin pedido, la de la ultima pestana del mismo proyecto (mayusculas y barras distintas en win32)',
    resolve({ tabs: [tab('fake-primera', 'D:\\Proyecto'), tab('fake-ultima', 'd:/proyecto/'), tab('fake-otro', 'D:\\Otro')] }) === 'fake-ultima',
    String(resolve({ tabs: [tab('fake-primera', 'D:\\Proyecto'), tab('fake-ultima', 'd:/proyecto/'), tab('fake-otro', 'D:\\Otro')] })));
  check('en linux las mayusculas separan proyectos',
    resolve({ platform: 'linux', cwd: '/p', tabs: [tab('fake-tab', '/P')] }) === 'fake-default');
  check('sin pestana del proyecto, la CLI por defecto', resolve({ tabs: [tab('fake-tab', 'D:\\Otro')] }) === 'fake-default');
  check('una consola del mismo proyecto no cuenta',
    resolve({ tabs: [tab(null, 'D:\\Proyecto', 'shell'), tab('fake-raro', 'D:\\Proyecto', 'shell')] }) === 'fake-default');
  check('sin nada, null', resolve({ defaultAgent: null }) === null);
  check('reanudando, la CLI de la sesion y no la de la pestana del proyecto',
    resolve({ resumeSessionId: 's', sessionAgent: 'fake-sesion', tabs: [tab('fake-tab', 'D:\\Proyecto')] }) === 'fake-sesion');
  check('reanudando una sesion que el indice no conoce, la por defecto y nunca la de la pestana',
    resolve({ resumeSessionId: 's', sessionAgent: null, tabs: [tab('fake-tab', 'D:\\Proyecto')] }) === 'fake-default');
  check('reanudando sin nada, null',
    resolve({ resumeSessionId: 's', sessionAgent: null, defaultAgent: null, tabs: [tab('fake-tab', 'D:\\Proyecto')] }) === null);
}

// ---------------------------------------------------------------------------
// 6. hello armado por el registro real, de punta a punta (paso 7)
// ---------------------------------------------------------------------------

{
  const { encodeServerMessage, parseServerMessage } = shared;
  const { summarizeAgents } = await import('../../web/src/agent-summary.ts');
  const real = createClaudeCodeAdapter();
  const agents = new AgentRegistry([real]);
  const helloFrom = () => parseServerMessage(encodeServerMessage({
    type: 'hello', protocolVersion: 6, agents: agents.list(), defaultAgent: agents.defaultAgent(),
    platform: process.platform, defaultCwd: home, shellName: null,
  }));
  const MARKER = 'CLAUDE_CODE_CHILD_SESSION';
  const savedMarker = process.env[MARKER];
  delete process.env[MARKER];

  try {
    const absent = helloFrom();
    const absentSummary = summarizeAgents(absent.agents, true);
    check('sin la CLI: hello la anuncia ausente y sin CLI por defecto',
      absent.agents.length === 1 && absent.agents[0].available === false && absent.defaultAgent === null, JSON.stringify(absent.agents));
    check('sin la CLI: el cartel dice el texto de siempre, byte por byte',
      absentSummary.cliAvailable === false && absentSummary.cliMissingMessage === esText(real.missingMessage()), String(absentSummary.cliMissingMessage));

    agents.get('claude-code').location = { resolvedPath: '/bin/claude', file: '/bin/claude', prefixArgs: [], version: '2.1.263' };
    const present = helloFrom();
    const presentSummary = summarizeAgents(present.agents, true);
    check('con la CLI: disponible, por defecto, y la etiqueta de la cabecera es su version',
      present.defaultAgent === 'claude-code' && presentSummary.cliAvailable && presentSummary.cliVersion === '2.1.263' &&
      presentSummary.cliMissingMessage === null, JSON.stringify(presentSummary));
    check('con la CLI: las capacidades llegan al cliente enteras',
      sameShape(present.agents[0].capabilities, real.capabilities), JSON.stringify(present.agents[0].capabilities));
    check('sin el marcador en el entorno, ningun aviso', presentSummary.environmentNotice === null);

    process.env[MARKER] = '1';
    check('con el marcador heredado, el aviso llega al cliente',
      summarizeAgents(helloFrom().agents, true).environmentNotice === 'child-session-marker');
  } finally {
    if (savedMarker === undefined) delete process.env[MARKER];
    else process.env[MARKER] = savedMarker;
    real.dispose();
  }
}

// ---------------------------------------------------------------------------
// Capacidades en la interfaz (paso 8)
// ---------------------------------------------------------------------------
//
// La web no tiene tests: una capacidad mal traducida esconde un control sin
// que falle nada (R10). Todo lo que la pantalla decide a partir de las
// capacidades pasa por `web/src/agent-ui.ts`, y aca se compara con lo que se
// veia antes, texto por texto.

{
  const { encodeServerMessage, parseServerMessage } = shared;
  const ui = await import('../../web/src/agent-ui.ts');
  const real = createClaudeCodeAdapter();
  const agents = new AgentRegistry([real]);
  agents.get('claude-code').location = { resolvedPath: '/bin/claude', file: '/bin/claude', prefixArgs: [], version: '2.1.263' };
  // Las capacidades tal como las ve el cliente: despues de viajar en hello.
  const hello = parseServerMessage(encodeServerMessage({
    type: 'hello', protocolVersion: 6, agents: agents.list(), defaultAgent: agents.defaultAgent(),
    platform: process.platform, defaultCwd: home, shellName: null,
  }));
  const claude = hello.agents[0];
  const controls = ui.controlsFor(claude.capabilities);

  // --- Con claude-code, todo encendido y con los valores de siempre ---
  check('claude-code: combo de modo con el ciclo de siempre, desde auto, con shift+tab',
    controls.modeCycle !== null && sameShape([...controls.modeCycle.modes], [...PERMISSION_MODE_CYCLE]) &&
    controls.modeCycle.launchMode === 'auto' && controls.modeCycle.keyLabel === 'shift+tab', JSON.stringify(controls.modeCycle));
  check('claude-code: combo de modelo con las opciones de siempre, en orden',
    controls.models !== null && JSON.stringify(controls.models) === JSON.stringify(MODEL_OPTIONS));
  check('claude-code: combo de esfuerzo con los niveles de siempre, en orden',
    controls.efforts !== null && JSON.stringify(controls.efforts) === JSON.stringify(EFFORT_OPTIONS));
  check('claude-code: imagenes, volver aqui, preguntas, @ruta, planes y nota, todo encendido',
    controls.imagesAllowed && controls.rewind && controls.questionsAnswerable && controls.fileMentions &&
    controls.plansAvailable && controls.noteSendable && controls.forceSend && controls.editQueue, JSON.stringify(controls));
  check('claude-code: el reloj de programar (hito 51)', controls.scheduledSend === true, JSON.stringify(controls));
  check('claude-code: pasar a una rama aparte (hito 54)', controls.moveToWorktree === true, JSON.stringify(controls));
  check('claude-code: el medidor mide con variantes', controls.contextWindowSource === 'usage-with-variants');

  // Hito 49: una pestana de revision arranco en plan, y el combo cuenta desde ahi.
  const reviewControls = ui.controlsFor(claude.capabilities, true);
  check('49 el combo de una pestana de revision parte de plan, con el mismo ciclo',
    reviewControls.modeCycle?.launchMode === 'plan' && sameShape([...reviewControls.modeCycle.modes], [...PERMISSION_MODE_CYCLE]) &&
      ui.shownMode(null, reviewControls.modeCycle) === 'plan', JSON.stringify(reviewControls.modeCycle));
  check('49 fuera de una pestana de revision, los controles son los de siempre', sameShape(ui.controlsFor(claude.capabilities, false), controls));

  // --- Sin capacidades, todo apagado ---
  const none = ui.controlsFor(NO_CAPABILITIES);
  check('sin capacidades: ningun combo',
    none.modeCycle === null && none.models === null && none.efforts === null, JSON.stringify(none));
  check('sin capacidades: sin imagenes, volver aqui, preguntas, @ruta, planes, nota ni medidor',
    !none.imagesAllowed && !none.rewind && !none.questionsAnswerable && !none.fileMentions &&
    !none.plansAvailable && !none.noteSendable && !none.forceSend && !none.editQueue && !none.scheduledSend &&
    !none.moveToWorktree && none.contextWindowSource === null, JSON.stringify(none));

  // --- Cada capacidad apaga su control y ninguno mas ---
  const controlOf = {
    permissionCycle: 'modeCycle', models: 'models', efforts: 'efforts', imagesByPath: 'imagesAllowed',
    rewind: 'rewind', questionCards: 'questionsAnswerable', fileMentions: 'fileMentions', plans: 'plansAvailable',
    contextWindowSource: 'contextWindowSource', readySignal: 'noteSendable', forceSend: 'forceSend',
    editQueue: 'editQueue', scheduledSend: 'scheduledSend', moveToWorktree: 'moveToWorktree',
  };
  for (const [capability, control] of Object.entries(controlOf)) {
    const without = ui.controlsFor({ ...claude.capabilities, [capability]: NO_CAPABILITIES[capability] });
    const changed = Object.keys(controls).filter((key) => JSON.stringify(without[key]) !== JSON.stringify(controls[key]));
    check(`sin ${capability} se apaga ${control} y nada mas`, sameShape(changed, [control]), changed.join(','));
  }

  const withCodexQueue = ui.controlsFor({ ...claude.capabilities, codexNativeQueue: true });
  const withoutCodexQueue = ui.controlsFor({ ...claude.capabilities, codexNativeQueue: false });
  const changedByCodexQueue = Object.keys(withCodexQueue).filter((key) =>
    JSON.stringify(withCodexQueue[key]) !== JSON.stringify(withoutCodexQueue[key]));
  // Hito 64: lo de volver atras con Codex cambia solo sus dos controles, y nada sin rewind.
  const keepsBoth = ui.controlsFor({ ...claude.capabilities, rewindKeepsFiles: true, editSentByRewind: true });
  const changedByKeeps = Object.keys(keepsBoth).filter((key) => JSON.stringify(keepsBoth[key]) !== JSON.stringify(controls[key]));
  const noRewind = ui.controlsFor({ ...claude.capabilities, rewind: false, rewindKeepsFiles: true, editSentByRewind: true });
  check('hito 64: rewindKeepsFiles y editSentByRewind encienden solo sus controles, y sin rewind ninguno',
    keepsBoth.rewindKeepsFiles && keepsBoth.editSentByRewind && !controls.rewindKeepsFiles && !controls.editSentByRewind &&
      sameShape(changedByKeeps, ['rewindKeepsFiles', 'editSentByRewind']) && !noRewind.rewindKeepsFiles && !noRewind.editSentByRewind,
    changedByKeeps.join(','));
  check('Codex: codexNativeQueue habilita solo su control',
    withCodexQueue.codexNativeQueue && !withoutCodexQueue.codexNativeQueue &&
    sameShape(changedByCodexQueue, ['codexNativeQueue']), changedByCodexQueue.join(','));

  // --- Modelo: se casa como siempre, dentro de lo que ofrece la CLI ---
  check('el modelo observado se casa con su opcion',
    ui.modelOptionIn(controls.models, 'claude-opus-5[1m]')?.value === 'opus[1m]' &&
    ui.modelOptionIn(controls.models, 'claude-haiku-4-5-20251001')?.value === 'haiku');
  check('un modelo desconocido no casa', ui.modelOptionIn(controls.models, 'gpt-5.6-terra') === null);
  check('una opcion que la CLI no ofrece no casa',
    ui.modelOptionIn(MODEL_OPTIONS.filter((option) => option.value !== 'opus[1m]'), 'claude-opus-5[1m]') === null);

  // --- Modo: lo que se muestra y su titulo, iguales a antes ---
  const cycle = controls.modeCycle;
  check('sin observacion se muestra el modo de arranque', ui.shownMode(null, cycle) === 'auto');
  check('el modo de arranque sale de la capacidad, no de una constante',
    ui.shownMode(null, { ...cycle, launchMode: 'plan' }) === 'plan');
  check('con observacion se muestra lo observado', ui.shownMode('plan', cycle) === 'plan');
  // Los de antes, con las tildes que les faltaban (§6.23).
  const modeTitles = {
    auto: 'Modo Automático: La CLI decide sola qué herramientas usar sin preguntar. Cambiarlo manda shift+tab a la pestaña CLI',
    default: 'Modo Manual: Pregunta antes de cada herramienta que no esté permitida. Cambiarlo manda shift+tab a la pestaña CLI',
    acceptEdits: 'Modo Aceptar ediciones: Acepta las ediciones de archivos sin preguntar. Cambiarlo manda shift+tab a la pestaña CLI',
    plan: 'Modo Plan: Investiga y propone un plan, sin tocar nada hasta que lo apruebes. Cambiarlo manda shift+tab a la pestaña CLI',
  };
  check('titulo del combo de modo igual al de antes',
    ui.modeTitle('auto', cycle) === modeTitles.auto, ui.modeTitle('auto', cycle));
  check('titulo de cada modo con la plantilla de antes',
    PERMISSION_MODE_CYCLE.every((mode) => ui.modeTitle(mode, cycle) === modeTitles[mode]),
    PERMISSION_MODE_CYCLE.map((mode) => ui.modeTitle(mode, cycle)).join(' | '));
  check('la tecla del titulo sale de la capacidad', ui.modeTitle('plan', { ...cycle, keyLabel: 'tab' }).endsWith('manda tab a la pestaña CLI'));

  // --- Solapas (M8: Memoria no se filtra) ---
  const tabs = ['cli', 'git', 'files', 'plans', 'memory'].map((id) => ({ id, label: id }));
  check('con planes: las cinco solapas, en orden',
    sameShape(ui.visiblePanelTabs(tabs, true).map((tab) => tab.id), ['cli', 'git', 'files', 'plans', 'memory']));
  check('sin planes: se va Planes y Memoria queda',
    sameShape(ui.visiblePanelTabs(tabs, false).map((tab) => tab.id), ['cli', 'git', 'files', 'memory']));
  check('la solapa guardada Planes se muestra como CLI si no hay planes', ui.effectivePanelTab('plans', false) === 'cli');
  check('con planes, Planes se muestra', ui.effectivePanelTab('plans', true) === 'plans');
  check('Memoria y las demas no dependen de los planes',
    ['memory', 'git', 'files', 'cli'].every((tab) => ui.effectivePanelTab(tab, false) === tab));

  // --- Dialogo de atajos (A9) ---
  const missing = { ...claude, available: false, version: null, missingMessage: 'falta' };
  const other = { ...claude, id: 'otra', label: 'Otra' };
  check('atajos: la CLI de la pestana activa', ui.shortcutsAgent('claude-code', [other, claude], 'otra') === claude);
  check('atajos sin pestana: la CLI por defecto', ui.shortcutsAgent(null, [other, claude], 'claude-code') === claude);
  check('atajos con una pestana de una CLI que no se conoce: la por defecto', ui.shortcutsAgent('otra-mas', [claude], 'claude-code') === claude);
  check('atajos con la CLI ausente: igual se habla de la registrada', ui.shortcutsAgent(null, [missing], null) === missing);
  check('atajos antes de hello: ninguna', ui.shortcutsAgent(null, [], null) === null);

  const cliShortcutsToday = [
    { keys: 'Esc', description: 'Interrumpir lo que la CLI esté haciendo' },
    { keys: 'Esc Esc', description: 'Abrir el menú de rewind' },
    { keys: 'Ctrl + C', description: 'Cancelar' },
    { keys: 'Ctrl + R', description: 'Buscar en el historial de comandos' },
    { keys: 'Ctrl + O', description: 'Ver la salida completa' },
    { keys: 'Shift + Tab', description: 'Cambiar el modo de permisos (con el foco en la terminal)' },
    { keys: 'Alt + V', description: 'Pegar una imagen del portapapeles' },
    { keys: 'Ctrl + V', description: 'Pegar texto del portapapeles' },
  ];
  check('atajos de la terminal de claude-code iguales a los de antes, en orden',
    JSON.stringify(ui.AGENT_UI['claude-code'].shortcuts) === JSON.stringify(cliShortcutsToday));
  check('cada CLI con adaptador tiene su entrada de pantalla',
    AGENT_IDS.every((id) => ui.AGENT_UI[id] !== undefined && ui.AGENT_UI[id].shortcuts.length > 0));

  const composerToday = [
    { keys: 'Enter', description: 'Enviar el mensaje' },
    { keys: 'Shift + Enter', description: 'Salto de línea sin enviar' },
    { keys: 'Ctrl + V', description: 'Pegar texto o una imagen (queda como miniatura)' },
    { keys: 'Esc', description: 'Interrumpir lo que la CLI esté haciendo' },
  ];
  check('atajos del cuadro con imagenes iguales a los de antes',
    JSON.stringify(ui.composerShortcuts(true)) === JSON.stringify(composerToday));
  const noImages = ui.composerShortcuts(false);
  check('atajos del cuadro sin imagenes: Ctrl+V no promete una imagen, lo demas igual',
    noImages.length === 4 && !noImages[2].description.includes('imagen') &&
    JSON.stringify([noImages[0], noImages[1], noImages[3]]) === JSON.stringify([composerToday[0], composerToday[1], composerToday[3]]),
    JSON.stringify(noImages));

  // --- Medidor (M7) ---
  check('archivo de instrucciones de claude-code', ui.instructionsFileFor('claude-code') === 'CLAUDE.md' && ui.instructionsFileFor(null) === null);
  check('titulo del medidor vacio igual al de antes, con sus tildes',
    ui.meterIdleDetail('CLAUDE.md') ===
      'La sesión todavía no midió ninguna respuesta. No arranca en cero: el prompt de sistema, las herramientas y el CLAUDE.md ya ocupan contexto, y el número real aparece con la primera respuesta.',
    ui.meterIdleDetail('CLAUDE.md'));
  check('titulo del medidor vacio sin archivo conocido: no nombra ninguno',
    !ui.meterIdleDetail(null).includes('CLAUDE.md') && ui.meterIdleDetail(null).includes('instrucciones'));

  // --- Punto de la pestana ---
  check('punto: libre, y abierta sin estado, con los titulos de antes',
    ui.restingDotTitle('idle') === 'Lista, sin nada en curso' && ui.restingDotTitle(undefined) === 'CLI abierta' &&
    ui.restingDotTitle('offline') === 'CLI abierta');
  check('punto: una CLI que no publica su estado lo dice', ui.restingDotTitle('unknown') === 'Esta CLI no publica su estado');

  // --- Reanudar desde la barra ---
  check('reanudar antes de hello: como siempre, habilitado', ui.sessionResumable([], 'claude-code') === true);
  check('reanudar con la CLI instalada', ui.sessionResumable([claude], 'claude-code') === true);
  check('reanudar con la CLI ausente: no', ui.sessionResumable([missing], 'claude-code') === false);
  check('reanudar con una CLI que no sabe reanudar: no',
    ui.sessionResumable([{ ...claude, capabilities: { ...claude.capabilities, resume: false } }], 'claude-code') === false);
  check('reanudar una sesion de una CLI que no esta en la lista: no', ui.sessionResumable([other], 'claude-code') === false);

  // --- Mandar una nota (M6) ---
  check('nota sin pestana: el titulo de antes',
    ui.noteSendTitle(false, null, false) === 'Abre una pestaña primero: la conversación se abre en su proyecto');
  check('nota vacia: el titulo de antes', ui.noteSendTitle(true, 'D:\\p', true) === 'La nota está vacía');
  check('nota lista: el titulo de antes',
    ui.noteSendTitle(true, 'D:\\p', false) === 'Mandar la nota al agente en una conversación nueva de D:\\p');
  check('nota con una CLI que no avisa cuando esta lista: lo dice, no pide abrir una pestana',
    ui.noteSendTitle(false, 'D:\\p', false).includes('no avisa') && !ui.noteSendTitle(false, 'D:\\p', false).startsWith('Abre'));
  // Hito 63: con Codex y Antigravity el titulo dice que lo que pregunte la CLI al arrancar se contesta en la solapa CLI.
  check('63 nota lista con una CLI que se mira por su pantalla: el titulo nuevo',
    ui.noteSendTitle(true, 'D:\\p', false, true) ===
      'Mandar la nota al agente en una conversación nueva de D:\\p. Si la CLI pregunta algo al arrancar, contéstalo en la solapa CLI y la nota sale sola');
  check('63 vacia o sin la capacidad, los titulos de antes',
    ui.noteSendTitle(true, 'D:\\p', true, true) === 'La nota está vacía' && ui.noteSendTitle(false, 'D:\\p', false, true).includes('no avisa'));
  check('63 firstMessageSend en una CLI sin readySignal prende la nota y su titulo, y nada mas',
    (() => {
      const base = { ...claude.capabilities, readySignal: false };
      const off = ui.controlsFor(base);
      const on = ui.controlsFor({ ...base, firstMessageSend: true });
      const changed = Object.keys(on).filter((key) => JSON.stringify(on[key]) !== JSON.stringify(off[key]));
      return sameShape(changed, ['noteSendable', 'noteSendsWhenScreenReady']) && on.noteSendable && on.noteSendsWhenScreenReady;
    })());
  check('63 con readySignal, firstMessageSend no cambia nada: la nota sigue por la senal',
    (() => {
      const off = ui.controlsFor(claude.capabilities);
      const on = ui.controlsFor({ ...claude.capabilities, firstMessageSend: true });
      return JSON.stringify(on) === JSON.stringify(off) && on.noteSendable && !on.noteSendsWhenScreenReady;
    })());


  // --- La pestana provisional (hito 31) ---
  //
  // `terminal.opened` no llega hasta que la pty esta viva, y eso puede tardar
  // segundos: sin ninguna senal, el clic no contestaba nada y el segundo
  // parecia el primero. Lo que se rompe en silencio es **donde** cae: al final
  // de la barra, la de verdad aparece en otro sitio y la barra parpadea.
  const pending = (requestId, cwd, label = '') => ({ requestId, cwd, agent: null, label, at: 0 });
  const tab = (terminalId, cwd, kind = 'agent') => ({ terminalId, kind, cwd });
  // Las rutas de Windows se arman sin escapes: el fixture pasa por varias
  // capas y un backslash de menos convertiria `D:\Mi App` en `D:Mi App`.
  const BS = String.fromCharCode(92);
  const winPath = (...parts) => parts.join(BS);

  check('la etiqueta es el nombre de la carpeta, como la de una pestana sin nombre',
    ui.pendingTabLabel(pending('r1', winPath('D:', 'Mi App'))) === 'Mi App',
    ui.pendingTabLabel(pending('r1', winPath('D:', 'Mi App'))));
  check('una etiqueta pedida gana (una continuacion trae la suya)',
    ui.pendingTabLabel(pending('r1', winPath('D:', 'Mi App'), 'Continuacion: x')) === 'Continuacion: x');

  const A = winPath('D:', 'A');
  const B = winPath('D:', 'B');
  const C = winPath('D:', 'C');
  const bar = [tab('t1', A), tab('t2', B), tab('t3', A)];
  const same = ui.pendingTabPlacements(bar, [pending('r1', A)], 'win32');
  check('cae junto a las de su proyecto, no al final (la regla del servidor)',
    same.length === 1 && same[0].index === 3, JSON.stringify(same.map((p) => p.index)));
  check('un proyecto nuevo cae al final',
    ui.pendingTabPlacements(bar, [pending('r1', C)], 'win32')[0].index === 3);
  const lower = ui.pendingTabPlacements(bar, [pending('r1', 'd:/a/')], 'win32');
  check('la clave es la normalizada: d:/a/ es la misma carpeta que D:\\A',
    lower[0].index === 3, JSON.stringify(lower.map((p) => p.index)));
  const two = ui.pendingTabPlacements(
    [tab('t1', A), tab('t2', B)],
    [pending('r1', A), pending('r2', A)],
    'win32',
  );
  check('dos pedidos del mismo proyecto caen uno detras del otro, no en el mismo sitio',
    two.length === 2 && two[0].index === 1 && two[1].index === 2,
    JSON.stringify(two.map((p) => p.index)));
  check('una consola no agrupa: la provisional va al final',
    ui.pendingTabPlacements([tab('s1', A, 'shell')], [pending('r1', A)], 'win32')[0].index === 1);
  check('sin pedidos no hay ninguna', ui.pendingTabPlacements(bar, [], 'win32').length === 0);

  // El candado del `+`: por proyecto, no en toda la barra.
  check('con un pedido en esa carpeta, el + se apaga', ui.openBlockedFor([pending('r1', A)], A, 'win32'));
  check('y con otra forma de escribir la misma carpeta, tambien',
    ui.openBlockedFor([pending('r1', 'd:/a/')], A, 'win32'));
  check('en otra carpeta no: abrir ahi no tiene por que esperar',
    !ui.openBlockedFor([pending('r1', A)], B, 'win32'));
  check('sin pedidos, nunca', !ui.openBlockedFor([], A, 'win32'));
  check('el titulo del + bloqueado',
    ui.openBlockedTitle() === 'Abriendo una pestaña en este proyecto…', ui.openBlockedTitle());
  check('el plazo de seguridad es mas del doble del peor lanzamiento medido',
    ui.PENDING_OPEN_TIMEOUT_MS === 20000, String(ui.PENDING_OPEN_TIMEOUT_MS));

  real.dispose();
}

// ---------------------------------------------------------------------------
// 11. El selector de carpetas no entra en las carpetas de las CLIs
// ---------------------------------------------------------------------------

{
  const { DirectoryPickers, DirectoryPickerError, isInsideProtected } = await import('../src/directory-picker.ts');
  const dir = path.join(root, 'protegida');
  check('la carpeta protegida misma', isInsideProtected(dir, [dir]));
  check('algo adentro de la carpeta protegida', isInsideProtected(path.join(dir, 'sub'), [dir]));
  check('una hermana con el mismo prefijo no', !isInsideProtected(`${dir}-otro`, [dir]));
  check('sin carpetas protegidas, nada lo es', !isInsideProtected(dir, []));
  check('cualquiera de varias', isInsideProtected(path.join(dir, 'x'), [path.join(root, 'otra'), dir]));

  // De punta a punta con lo que declara el registro: el home temporal tiene
  // `.claude` y una carpeta de proyecto.
  const real = createClaudeCodeAdapter();
  const agents = new AgentRegistry([real]);
  await mkdir(path.join(home, '.claude'), { recursive: true });
  await mkdir(path.join(home, 'proyecto-visible'), { recursive: true });
  const pickers = new DirectoryPickers(agents.protectedDirs());
  const listing = await pickers.open();
  check('el selector lista el home sin la carpeta de la CLI',
    listing.entries.includes('proyecto-visible') && !listing.entries.includes('.claude'), JSON.stringify(listing.entries));
  const rejection = async (run) => {
    try { await run(); return null; } catch (error) { return error; }
  };
  const entered = await rejection(() => pickers.enter(listing.pickerId, '.claude'));
  check('no se puede entrar a la carpeta de la CLI: ni siquiera esta en el listado',
    entered instanceof DirectoryPickerError && /no está en el listado/.test(esText(entered.text)), String(entered?.message));

  // La proteccion de `enter` es una segunda defensa: por el listado no se
  // llega nunca, porque lo protegido no se lista. Para probarla hace falta
  // una carpeta que se listo **antes** de quedar protegida, y eso es lo que
  // hace este arreglo, que el selector recibe por referencia.
  const lateProtected = [];
  const latePickers = new DirectoryPickers(lateProtected);
  const lateListing = await latePickers.open();
  check('antes de protegerla, la carpeta se lista', lateListing.entries.includes('proyecto-visible'), JSON.stringify(lateListing.entries));
  lateProtected.push(path.join(home, 'proyecto-visible'));
  const lateEntered = await rejection(() => latePickers.enter(lateListing.pickerId, 'proyecto-visible'));
  check('enter rechaza una carpeta protegida aunque estuviera en el listado: lo frena la proteccion',
    lateEntered instanceof DirectoryPickerError && /es de la CLI/.test(esText(lateEntered.text)), String(lateEntered?.message));
  check('y el selector no se movio', latePickers.currentPath(lateListing.pickerId) === home, String(latePickers.currentPath(lateListing.pickerId)));
  latePickers.closeAll();
  const created = await rejection(() => pickers.create(listing.pickerId, '.claude'));
  check('ni crear una carpeta con su ruta: lo frena la proteccion, no el disco',
    created instanceof DirectoryPickerError && /carpeta de la CLI/.test(esText(created.text)), String(created?.message));

  // OneDrive (07-10-2026): `readdir` marca como enlace todo punto de
  // reanalisis, tambien la carpeta de los archivos a pedido, y el selector la
  // escondia. Se ofrece si `lstat` dice carpeta y no enlace; un enlace o una
  // junction de verdad, no.
  const { isListedDirectory } = await import('../src/directory-picker.ts');
  const entry = (name, isDir, isLink) => ({ name, isDirectory: () => isDir, isSymbolicLink: () => isLink });
  const stats = (isDir, isLink) => async () => ({ isDirectory: () => isDir, isSymbolicLink: () => isLink });
  check('una carpeta comun se ofrece, un archivo no',
    (await isListedDirectory(home, entry('a', true, false))) && !(await isListedDirectory(home, entry('b', false, false))));
  check('la carpeta de OneDrive, que readdir marca como enlace y lstat como carpeta, se ofrece',
    await isListedDirectory(home, entry('OneDrive', false, true), stats(true, false)));
  check('un enlace o una junction de verdad no, ni uno que no se puede leer',
    !(await isListedDirectory(home, entry('atajo', false, true), stats(false, true))) &&
      !(await isListedDirectory(home, entry('roto', false, true), async () => { throw new Error('EPERM'); })));

  // De punta a punta: una junction hacia la carpeta de la CLI no aparece, aunque
  // su nombre no sea el de la carpeta protegida.
  const { symlink } = await import('node:fs/promises');
  await symlink(path.join(home, '.claude'), path.join(home, 'atajo-a-la-cli'), 'junction');
  const withLink = await new DirectoryPickers(agents.protectedDirs()).open();
  check('una junction hacia la carpeta de la CLI no se lista; las carpetas comunes, si',
    !withLink.entries.includes('atajo-a-la-cli') && withLink.entries.includes('proyecto-visible'), JSON.stringify(withLink.entries));

  pickers.closeAll();
  real.dispose();
}

// ---------------------------------------------------------------------------
// Historial de claude-code
// ---------------------------------------------------------------------------

{
  const history = adapter.history;
  check('sin carpeta de historial, list es null', (await history.list()) === null);
  check('la raiz observada es la del historial',
    history.roots().length === 1 && history.roots()[0].path === sessionsRoot() &&
    history.roots()[0].accepts('x.jsonl') && !history.roots()[0].accepts('x.json'));

  const projectCwd = path.join(root, 'proyecto-historial');
  await mkdir(projectCwd, { recursive: true });
  const sessionId = 'aaaaaaaa-1111-4111-8111-111111111111';
  const file = sessionFilePath(projectCwd, sessionId);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file,
    line({ type: 'ai-title', aiTitle: 'Titulo generado', sessionId }) +
    userLine('u1', projectCwd, 'hola') +
    line({ type: 'cost-state', modelUsage: { 'claude-opus-5[1m]': {} } }));
  await writeFile(path.join(path.dirname(file), 'notas.txt'), 'no es una sesion');

  const items = await history.list();
  check('list enumera la sesion y nada mas', items?.length === 1, JSON.stringify(items));
  const [item] = items ?? [];
  check('el item trae ref, id y grupo',
    item?.ref === file && item?.sessionId === sessionId && item?.group === path.basename(path.dirname(file)));
  check('item de la misma ref da lo mismo', sameShape(await history.item(file), item));
  check('item de algo que no existe es null', (await history.item(path.join(root, 'no.jsonl'))) === null);

  check('changedRefs de una sesion es esa sesion', sameShape(await history.changedRefs(file), [file]));
  check('changedRefs de otra cosa en la carpeta es null', (await history.changedRefs(path.join(path.dirname(file), 'notas.txt'))) === null);
  check('changedRefs fuera de la raiz es null', (await history.changedRefs(path.join(root, 'otro', 'x.jsonl'))) === null);

  const scanned = await history.scan(item);
  check('scan lee el cwd del archivo', scanned.cwd === projectCwd, String(scanned.cwd));
  check('scan trae el titulo y deja agent y archived para el indice',
    scanned.summary.title === 'Titulo generado' && scanned.summary.titleSource === 'ai' &&
    !('archived' in scanned.summary) && !('agent' in scanned.summary), JSON.stringify(scanned.summary));
  check('scan guarda los ids de modelo en extra', sameShape(scanned.extra, { modelIds: ['claude-opus-5[1m]'] }));

  check('exists con archivo', (await history.exists(projectCwd, sessionId)) === true);
  check('exists sin archivo', (await history.exists(projectCwd, 'bbbbbbbb-2222-4222-8222-222222222222')) === false);

  // Lo que el escaneo aprende alimenta al medidor: una sesion nueva de la
  // misma instalacion, sin cost-state propio ni configuracion, ya sabe que
  // corre en 1M.
  const otherId = 'cccccccc-3333-4333-8333-333333333333';
  const otherFile = sessionFilePath(projectCwd, otherId);
  await writeFile(otherFile, userLine('u2', projectCwd, 'otra') + assistantLine('a2', 'claude-opus-5', 5000));
  const learned = history.follow({ cwd: projectCwd, sessionId: otherId });
  await learned.start();
  await learned.poll();
  check('el escaneo le ensena la variante al seguidor', learned.getUsage().contextWindow === 1000000,
    String(learned.getUsage().contextWindow));

  // Lo mismo desde la cache, con un adaptador recien creado.
  const restoredAdapter = createClaudeCodeAdapter();
  restoredAdapter.history.restored(item, { modelIds: 'no es una lista' });
  const beforeRestore = restoredAdapter.history.follow({ cwd: projectCwd, sessionId: otherId });
  await beforeRestore.poll();
  check('un extra mal formado no ensena nada', beforeRestore.getUsage().contextWindow === 200000,
    String(beforeRestore.getUsage().contextWindow));
  restoredAdapter.history.restored(item, { modelIds: ['claude-opus-5[1m]'] });
  const afterRestore = restoredAdapter.history.follow({ cwd: projectCwd, sessionId: otherId });
  await afterRestore.poll();
  check('restored ensena lo mismo que el escaneo', afterRestore.getUsage().contextWindow === 1000000,
    String(afterRestore.getUsage().contextWindow));
  restoredAdapter.dispose();

  const plans = history.plans;
  check('los planes estan declarados', plans !== null && typeof plans.describe === 'function' && typeof plans.read === 'function');
}

// ---------------------------------------------------------------------------
// 9. El seguidor de sesion
// ---------------------------------------------------------------------------

{
  const follow9 = createClaudeCodeAdapter();
  const projectCwd = path.join(root, 'proyecto-9');
  const settingsFile = path.join(projectCwd, '.claude', 'settings.json');
  await mkdir(path.dirname(settingsFile), { recursive: true });
  await writeFile(settingsFile, JSON.stringify({ model: 'opus[1m]' }));

  const sessionId = 'dddddddd-4444-4444-8444-444444444444';
  const file = sessionFilePath(projectCwd, sessionId);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, userLine('u1', projectCwd, 'hola') + assistantLine('a1', 'claude-opus-5', 5000));

  const follower = follow9.history.follow({ cwd: projectCwd, sessionId });
  check('label es la ruta del archivo', follower.label === file, follower.label);
  await follower.start();
  await follower.poll();
  check('la configuracion se aplica antes de la primera lectura: 1M',
    follower.getUsage().contextWindow === 1000000, String(follower.getUsage().contextWindow));

  await writeFile(settingsFile, JSON.stringify({ model: 'opus' }));
  await appendFile(file,
    userLine('u2', projectCwd, '<command-name>/model</command-name><command-args>opus</command-args>') +
    assistantLine('a2', 'claude-opus-5', 6000));
  const result = await follower.poll();
  check('el poll trae lo nuevo', result.added.length >= 1, String(result.added.length));
  check('un /model relee la configuracion en el mismo poll: 200k',
    follower.getUsage().contextWindow === 200000, String(follower.getUsage().contextWindow));

  check('noticeChange de su ruta es true', follower.noticeChange(file) === true);
  check('noticeChange de otra ruta es false', follower.noticeChange(path.join(path.dirname(file), 'otra.jsonl')) === false);
  check('una sesion ya leida no se muda por un archivo con su nombre',
    follower.noticeChange(path.join(sessionsRoot(), 'otra-carpeta', `${sessionId}.jsonl`)) === false && follower.label === file);

  // Re-apuntado: solo un seguidor que todavia espera su archivo se muda.
  const waitingId = 'eeeeeeee-5555-4555-8555-555555555555';
  const waiting = follow9.history.follow({ cwd: projectCwd, sessionId: waitingId });
  await waiting.start();
  await waiting.poll();
  check('sin archivo, el seguidor espera', waiting.getState() === 'waiting');
  const elsewhere = path.join(sessionsRoot(), 'D--otra-forma', `${waitingId.toUpperCase()}.jsonl`);
  check('un archivo ajeno no lo mueve', waiting.noticeChange(path.join(sessionsRoot(), 'x', 'ajeno.jsonl')) === false);
  const originalWarn = console.warn;
  console.warn = () => undefined;
  const moved = waiting.noticeChange(elsewhere);
  console.warn = originalWarn;
  check('un <id>.jsonl en otra carpeta lo muda ahi', moved === true && waiting.label === elsewhere, waiting.label);

  // El aviso del watcher trae las mayusculas de la carpeta en disco, y la ruta
  // propia las del `cwd` de la pestana. En Windows son el mismo archivo: una
  // sesion ya leida que no reconoce su aviso se queda congelada, porque el
  // re-apuntado solo entra mientras espera.
  const { isSameFilePath } = await import('../src/agents/claude-code/session-follower.ts');
  check('misma ruta con otras mayusculas: el mismo archivo en win32',
    isSameFilePath('C:\\h\\.claude\\projects\\D--Agent-X\\a.jsonl', 'c:\\H\\.claude\\projects\\d--agent-x\\A.jsonl', 'win32'));
  check('con otras barras y un \\\\?\\ tambien, en win32',
    isSameFilePath('C:\\h\\projects\\D--Agent-X\\a.jsonl', '\\\\?\\C:/h/projects/D--Agent-X/a.jsonl', 'win32'));
  check('otras mayusculas en linux son otro archivo',
    !isSameFilePath('/h/.claude/projects/-home-Agent-X/a.jsonl', '/h/.claude/projects/-home-agent-x/a.jsonl', 'linux'));
  check('otro archivo no es el mismo en ninguna',
    !isSameFilePath('C:\\p\\a.jsonl', 'C:\\p\\b.jsonl', 'win32') && !isSameFilePath('/p/a.jsonl', '/p/b.jsonl', 'linux'));

  const casedCwd = path.join(root, 'Agent Mayus');
  const casedId = 'ffffffff-6666-4666-8666-666666666666';
  const realFile = sessionFilePath(casedCwd, casedId);
  await mkdir(path.dirname(realFile), { recursive: true });
  await writeFile(realFile, userLine('u1', casedCwd, 'hola') + assistantLine('a1', 'claude-opus-5', 5000));
  if (process.platform === 'win32') {
    const lowerCwd = path.join(root, 'agent mayus');
    const cased = follow9.history.follow({ cwd: lowerCwd, sessionId: casedId });
    await cased.start();
    await cased.poll();
    check('un cwd con otras mayusculas lee el archivo de la carpeta real',
      cased.getState() === 'live' && cased.label !== realFile, `${cased.getState()} ${cased.label}`);
    check('y reconoce el aviso del watcher, que trae las mayusculas de la carpeta',
      cased.noticeChange(realFile) === true && cased.label !== realFile, cased.label);
    await appendFile(realFile, assistantLine('a2', 'claude-opus-5', 6000));
    const fresh = await cased.poll();
    check('lo que llega despues se lee', fresh.added.length >= 1, String(fresh.added.length));
  } else {
    console.log('SALTO un cwd con otras mayusculas: solo en Windows el disco no las distingue');
  }

  follow9.dispose();
}

// ---------------------------------------------------------------------------
// Estado del proceso de claude-code
// ---------------------------------------------------------------------------

{
  const statusAdapter = createClaudeCodeAdapter();
  const sessionId = 'ffffffff-6666-4666-8666-666666666666';
  const stateDir = path.join(home, '.claude', 'sessions');
  await mkdir(stateDir, { recursive: true });
  const stateFile = path.join(stateDir, '4242.json');
  const writeState = (state) => writeFile(stateFile, JSON.stringify({ sessionId, ...state }));

  const seen = [];
  await writeState({ status: 'algo-nuevo' });
  const stop = statusAdapter.status.subscribe(sessionId, (status) => seen.push(status));
  check('un estado nativo desconocido se lee como ocupada',
    await waitFor(() => seen.length >= 1) && sameShape(seen[0], { activity: 'busy', waitingFor: null }), JSON.stringify(seen));

  await writeState({ status: 'waiting', waitingFor: 'permission prompt' });
  check('esperando trae su etiqueta cruda',
    await waitFor(() => seen.length >= 2) && sameShape(seen[1], { activity: 'waiting', waitingFor: 'permission prompt' }), JSON.stringify(seen));

  // `shell` es libre con un comando de consola en segundo plano (§4.13): con
  // un servidor de desarrollo abierto, la pestana quedaba "trabajando" horas.
  await writeState({ status: 'shell' });
  check('libre con un comando en segundo plano (`shell`) se lee como libre',
    await waitFor(() => seen.length >= 3) && sameShape(seen[2], { activity: 'idle', waitingFor: null }), JSON.stringify(seen));
  check('waitUntilReady con un comando en segundo plano', (await statusAdapter.status.waitUntilReady(sessionId, 2000)) === true);

  await writeState({ status: 'idle', waitingFor: 'sobra' });
  check('libre no arrastra etiqueta',
    await waitFor(() => seen.length >= 4) && sameShape(seen[3], { activity: 'idle', waitingFor: null }), JSON.stringify(seen));
  check('waitUntilReady con la CLI libre', (await statusAdapter.status.waitUntilReady(sessionId, 2000)) === true);

  await rm(stateFile);
  check('sin archivo, el listener recibe null', await waitFor(() => seen.length >= 5) && seen[4] === null, JSON.stringify(seen));
  stop();
  statusAdapter.dispose();
}

/*
  Hito 51: el archivo de una CLI matada a la fuerza queda (medido con la
  2.1.310) y no dice nada de ahora. Uno que trae `pid` cuenta solo si ese
  proceso vive; uno sin `pid`, como los de arriba, cuenta igual que antes.
*/
{
  const statusAdapter = createClaudeCodeAdapter();
  const stateDir = path.join(home, '.claude', 'sessions');
  await mkdir(stateDir, { recursive: true });
  const deadPid = 0x7ffffff0;
  const staleId = 'eeeeeeee-5555-4555-8555-555555555555';
  const liveId = 'dddddddd-4444-4444-8444-444444444444';
  const staleFile = path.join(stateDir, `${deadPid}.json`);
  const liveFile = path.join(stateDir, `${process.pid}.json`);
  await writeFile(staleFile, JSON.stringify({ pid: deadPid, sessionId: staleId, status: 'idle' }));
  await writeFile(liveFile, JSON.stringify({ pid: process.pid, sessionId: liveId }));
  check('51.3 el archivo de un proceso muerto no cuenta: no esta lista', (await statusAdapter.status.waitUntilReady(staleId, 900)) === false);
  check('51.3 ni tiene la conversacion abierta', (await statusAdapter.status.isOpen?.(staleId)) === false);
  check('51.3 un proceso vivo la tiene abierta aunque todavia no escribio su estado', (await statusAdapter.status.isOpen?.(liveId)) === true);
  check('51.3 una conversacion sin archivo no esta abierta', (await statusAdapter.status.isOpen?.('ffffffff-0000-4000-8000-000000000000')) === false);
  await writeFile(staleFile, JSON.stringify({ sessionId: staleId, status: 'idle' }));
  check('51.3 sin `pid`, como las versiones de antes, cuenta: lista y abierta',
    (await statusAdapter.status.waitUntilReady(staleId, 2000)) === true && (await statusAdapter.status.isOpen?.(staleId)) === true);
  await rm(staleFile);
  await rm(liveFile);
  statusAdapter.dispose();
}

/*
  28-12-2026 (§4.13): Windows vuelve a repartir los numeros de proceso. La CLI que
  se cerro con la app a la noche dejo su archivo en "libre"; a la manana su numero
  era de otro programa, y tapaba al de la CLI de hoy, que trabajaba en la misma
  conversacion: la pestana se veia detenida.
*/
{
  const { CliStatusWatcher } = await import('../src/agents/claude-code/cli-status.ts');
  const { ProcessOwners, processBirths } = await import('../src/process-owner.ts');
  const stateDir = path.join(home, '.claude', 'sessions');
  const talk = 'cccccccc-3333-4333-8333-333333333333';
  const HOUR = 3_600_000;
  const morning = Date.now();

  /** Una carpeta con esos archivos, y unos procesos de mentira: el que nacio, y a que hora. */
  const scene = async (files, born) => {
    await rm(stateDir, { recursive: true, force: true });
    await mkdir(stateDir, { recursive: true });
    for (const [pid, state] of Object.entries(files)) {
      await writeFile(path.join(stateDir, `${pid}.json`), JSON.stringify({ pid: Number(pid), sessionId: talk, ...state }));
    }
    const world = { now: morning, born: new Map(Object.entries(born).map(([pid, at]) => [Number(pid), at])), asked: [], silent: false };
    const owners = new ProcessOwners({
      isAlive: (pid) => world.born.has(pid),
      births: async (pids) => {
        world.asked.push([...pids]);
        // Windows tarda: sin esto, una segunda lectura nunca llega con la primera esperando.
        await new Promise((resolve) => setTimeout(resolve, 30));
        return new Map(world.silent ? [] : pids.filter((pid) => world.born.has(pid)).map((pid) => [pid, world.born.get(pid)]));
      },
      now: () => world.now,
    });
    return { world, watcher: new CliStatusWatcher(owners) };
  };
  const lastNight = { startedAt: morning - 12 * HOUR, status: 'idle' };
  const today = { startedAt: morning - 2_000, status: 'busy' };

  // El caso del usuario: el numero de anoche nacio de nuevo a la manana, con otro programa.
  const reported = await scene({ 21748: today, 33744: lastNight }, { 21748: morning - 3_000, 33744: morning - 90_000 });
  const seen = [];
  const stop = reported.watcher.subscribe(talk, (status) => seen.push(status?.status ?? null));
  check('4.13 con el numero de la CLI de anoche en otro programa, la pestana sigue a la de hoy: trabajando',
    await waitFor(() => seen.length > 0) && seen[0] === 'busy', JSON.stringify(seen));
  stop();

  // Lo mismo sin poder distinguirlas: Windows no contesta, o las dos viven. El orden de la carpeta no decide.
  for (const [older, newer] of [[1111, 9999], [9999, 1111]]) {
    const both = await scene({ [older]: lastNight, [newer]: today }, { [older]: morning - 13 * HOUR, [newer]: morning - 3_000 });
    check(`4.13 con dos CLIs vivas en la misma conversacion manda la ultima en arrancar (${older} y ${newer})`,
      (await both.watcher.read(talk))?.status === 'busy');
  }

  const inherited = await scene({ 33744: lastNight }, { 33744: morning - 90_000 });
  check('4.13 el archivo cuyo numero es de otro programa no dice nada', (await inherited.watcher.read(talk)) === null);
  check('4.13 ni deja la conversacion por abierta: lo programado puede salir', (await inherited.watcher.isOpen(talk)) === false);
  check('4.13 ni la da por lista antes de que arranque la CLI', (await inherited.watcher.waitUntilIdle(talk, 0)) === false);
  check('4.13 y con una pregunta alcanza para siempre', inherited.world.asked.length === 1, JSON.stringify(inherited.world.asked));

  const terminal = await scene({ 33744: lastNight }, { 33744: lastNight.startedAt + 1_500 });
  check('4.13 (control) una CLI viva de antes de abrir la app cuenta, aunque las dos horas difieran un poco',
    (await terminal.watcher.read(talk))?.status === 'idle' && (await terminal.watcher.isOpen(talk)) === true);
  await Promise.all([terminal.watcher.read(talk), terminal.watcher.read(talk), terminal.watcher.isOpen(talk)]);
  terminal.world.now += 50_000;
  await terminal.watcher.read(talk);
  terminal.world.now += 50_000;
  await terminal.watcher.read(talk);
  check('4.13 y mientras se la mira no se vuelve a preguntar', terminal.world.asked.length === 1, JSON.stringify(terminal.world.asked));
  terminal.world.now += 8 * HOUR;
  terminal.world.born.set(33744, terminal.world.now - HOUR);
  check('4.13 despues de horas sin mirar (la PC suspendida) se pregunta otra vez, y si ya es otro no cuenta',
    (await terminal.watcher.read(talk)) === null && terminal.world.asked.length === 2, JSON.stringify(terminal.world.asked));

  const together = await scene({ 33744: lastNight }, { 33744: lastNight.startedAt - 500 });
  await Promise.all([together.watcher.read(talk), together.watcher.isOpen(talk), together.watcher.read(talk)]);
  check('4.13 tres lecturas a la vez hacen una sola pregunta', together.world.asked.length === 1, JSON.stringify(together.world.asked));

  const opened = await scene({ 21748: today }, { 21748: morning - 3_000 });
  await opened.watcher.read(talk);
  opened.world.now += 50_000;
  await opened.watcher.read(talk);
  opened.world.now += 50_000;
  check('4.13 por una CLI que se acaba de abrir no se le pregunta nada a Windows',
    (await opened.watcher.read(talk))?.status === 'busy' && opened.world.asked.length === 0, JSON.stringify(opened.world.asked));
  opened.world.born.delete(21748);
  check('4.13 al cerrarse deja de contar', (await opened.watcher.read(talk)) === null);
  opened.world.born.set(21748, opened.world.now);
  check('4.13 y si otro programa toma su numero enseguida, tampoco, sin preguntar',
    (await opened.watcher.read(talk)) === null && (await opened.watcher.isOpen(talk)) === false && opened.world.asked.length === 0);

  const silent = await scene({ 33744: lastNight }, { 33744: morning - 90_000 });
  silent.world.silent = true;
  check('4.13 si Windows no contesta, cuenta como antes', (await silent.watcher.read(talk))?.status === 'idle');
  await silent.watcher.read(talk);
  check('4.13 y no se le insiste en cada vuelta', silent.world.asked.length === 1, JSON.stringify(silent.world.asked));

  for (const startedAt of [undefined, '2026-12-27', 1_798_416_706]) {
    const undated = await scene({ 33744: { status: 'idle', startedAt } }, { 33744: morning - 90_000 });
    check(`4.13 sin una hora de arranque que se entienda (${startedAt}) cuenta mientras su numero viva, sin preguntar`,
      (await undated.watcher.read(talk))?.status === 'idle' && undated.world.asked.length === 0);
  }

  // Contra el sistema de verdad: este proceso, y un numero que no existe.
  const births = await processBirths([process.pid, 0x7ffffff0]);
  if (process.platform === 'win32') {
    check('4.13 Windows dice cuando nacio este proceso', Math.abs((births.get(process.pid) ?? 0) - performance.timeOrigin) < 10_000,
      `${births.get(process.pid)} contra ${performance.timeOrigin}`);
    check('4.13 y de uno que no existe no dice nada', births.size === 1);
    // Los numeros van de a 4. El 4 es el del sistema, que no nace como los demas.
    const locked = [];
    for (let pid = 8; pid < 40_000 && locked.length < 5; pid += 4) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        if (error.code === 'EPERM') locked.push(pid);
      }
    }
    if (locked.length === 0) console.log('SALTO los procesos del sistema: esta cuenta los abre todos');
    else {
      check('4.13 tambien de los que esta cuenta no puede abrir, los del sistema: tambien heredan numeros',
        (await processBirths(locked)).size > 0, locked.join(' '));
    }
    // Sin PowerShell, y con uno que Windows no deja arrancar: Node no avisa igual (el segundo lo lanza en el acto).
    const systemRoot = process.env['SystemRoot'];
    process.env['SystemRoot'] = path.join(root, 'sin-powershell');
    const fake = path.join(process.env['SystemRoot'], 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    check('4.13 sin PowerShell no se sabe, y no falla', (await processBirths([process.pid])).size === 0);
    await mkdir(path.dirname(fake), { recursive: true });
    await writeFile(fake, 'no es un programa');
    check('4.13 y con uno que no puede arrancar, tampoco', (await processBirths([process.pid])).size === 0);
    process.env['SystemRoot'] = systemRoot;
  } else {
    check('4.13 fuera de Windows no se pregunta', births.size === 0);
  }

  // De punta a punta, con el adaptador: el numero de este chequeo, en el archivo de una CLI de ayer.
  await scene({ [process.pid]: lastNight }, {});
  const realAdapter = createClaudeCodeAdapter();
  const counts = process.platform !== 'win32';
  check('4.13 el adaptador, con procesos de verdad: el archivo de ayer con el numero de este proceso no cuenta (en Windows)',
    (await realAdapter.status.isOpen?.(talk)) === counts && (await realAdapter.status.waitUntilReady(talk, 0)) === counts);
  await scene({ [process.pid]: { ...lastNight, startedAt: Math.round(performance.timeOrigin) + 300 } }, {});
  check('4.13 (control) y el de este proceso, si',
    (await realAdapter.status.isOpen?.(talk)) === true && (await realAdapter.status.waitUntilReady(talk, 0)) === true);
  realAdapter.dispose();
  await rm(stateDir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// El hub de conversaciones sobre el adaptador (paso 6)
// ---------------------------------------------------------------------------

const { ConversationHub } = await import('../src/conversation-hub.ts');

/**
 * Un registro de terminales de mentira: el hub le pide descriptores y escucha
 * los cambios de sesion, que aca no pasan nunca. Sin pty viva: una llamada a
 * herramienta abierta no bloquea nada (eso lo prueba check-codex-adapter).
 */
const fakeTerminals = (descriptors) => ({
  get: (terminalId) => descriptors.find((d) => d.terminalId === terminalId) ?? null,
  on: () => undefined,
  launchedAtOf: () => null,
});
const descriptorOf = (terminalId, { agent = 'claude-code', cwd, sessionId, kind = 'agent' }) => ({
  terminalId, kind, cwd, agent, sessionId, label: terminalId, resumed: false,
  createdAt: 0, alive: true, exitCode: null, sleeping: false,
});
/** Junta lo que emite el hub, por evento. */
const recordHub = (hub) => {
  const events = { append: [], mode: [], waiting: [], state: [], plans: [], reset: [] };
  for (const name of Object.keys(events)) hub.on(name, (...args) => events[name].push(args));
  return events;
};

{
  // Con claude-code de verdad: la configuracion antes de la primera lectura, el
  // modo de arranque desde la capacidad y un /model releido antes de emitir.
  const hubAdapter = createClaudeCodeAdapter();
  const hubAgents = new AgentRegistry([hubAdapter]);
  const projectCwd = path.join(root, 'proyecto-hub');
  const settingsFile = path.join(projectCwd, '.claude', 'settings.json');
  await mkdir(path.dirname(settingsFile), { recursive: true });
  await writeFile(settingsFile, JSON.stringify({ model: 'opus[1m]' }));
  const sessionId = '11111111-7777-4777-8777-777777777777';
  const file = sessionFilePath(projectCwd, sessionId);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, userLine('u1', projectCwd, 'hola') + assistantLine('a1', 'claude-opus-5', 5000));

  const hub = new ConversationHub(fakeTerminals([
    descriptorOf('t-cc', { cwd: projectCwd, sessionId }),
    descriptorOf('t-consola', { cwd: projectCwd, sessionId: '', agent: null, kind: 'shell' }),
    descriptorOf('t-sin-adaptador', { cwd: projectCwd, sessionId, agent: 'cli-que-no-esta' }),
  ]), hubAgents);
  const seen = recordHub(hub);

  check('sin suscripcion, el hub no inventa un modo', hub.getPermissionMode('t-cc') === null);
  const snapshot = await hub.subscribe('t-cc');
  check('el hub sigue la sesion con el seguidor del adaptador',
    snapshot?.state === 'live' && snapshot.events.length === 2, JSON.stringify(snapshot?.state));
  check('el hub aplica la configuracion antes de la primera lectura: 1M',
    snapshot?.usage.contextWindow === 1000000, String(snapshot?.usage.contextWindow));
  check('el modo de arranque sale de la capacidad de la CLI',
    snapshot?.permissionMode === hubAdapter.capabilities.permissionCycle.launchMode &&
    hub.getPermissionMode('t-cc') === LAUNCH_PERMISSION_MODE, String(snapshot?.permissionMode));

  // Un /model: el append ya sale con la ventana nueva, no un turno despues.
  await writeFile(settingsFile, JSON.stringify({ model: 'opus' }));
  await appendFile(file,
    userLine('u2', projectCwd, '<command-name>/model</command-name><command-args>opus</command-args>') +
    assistantLine('a2', 'claude-opus-5', 6000));
  hub.onHistoryChanged('otra-cli', file);
  hub.onHistoryChanged('claude-code', file);
  check('un aviso del historial de su CLI dispara la lectura', await waitFor(() => seen.append.length >= 1));
  const [, , appendedUsage, appendedMode] = seen.append[0] ?? [];
  check('un /model se relee antes de emitir: el append ya dice 200k',
    appendedUsage?.contextWindow === 200000, String(appendedUsage?.contextWindow));
  check('el append lleva el modo de arranque', appendedMode === LAUNCH_PERMISSION_MODE, String(appendedMode));
  check('y se avisa el modo una vez', seen.mode.length === 1 && seen.mode[0][1] === LAUNCH_PERMISSION_MODE, JSON.stringify(seen.mode));

  // El estado que publica la CLI llega al hub por el adaptador.
  const stateFile = path.join(home, '.claude', 'sessions', '4343.json');
  await mkdir(path.dirname(stateFile), { recursive: true });
  await writeFile(stateFile, JSON.stringify({ sessionId, status: 'waiting', waitingFor: 'permission prompt' }));
  check('la barra de espera sale del estado del adaptador',
    await waitFor(() => seen.waiting.some(([, waitingFor]) => waitingFor === 'permission prompt')), JSON.stringify(seen.waiting));
  await rm(stateFile);
  check('y se apaga cuando la CLI deja de esperar',
    await waitFor(() => seen.waiting.at(-1)?.[1] === null), JSON.stringify(seen.waiting));

  const console9 = await hub.subscribe('t-consola');
  check('una consola no tiene conversacion', console9?.state === 'unavailable' && console9.permissionMode === null);
  const orphan = await hub.subscribe('t-sin-adaptador');
  check('una CLI sin adaptador tampoco, y no lanza', orphan?.state === 'unavailable');

  hub.disposeAll();
  hubAgents.disposeAll();
}

// ---------------------------------------------------------------------------
// 54. Una conversacion que se paso a una rama aparte (§4.11.2, §6.38)
// ---------------------------------------------------------------------------

{
  /*
    Medido en c19: retomada desde la carpeta de la rama, Claude Code sigue
    escribiendo el archivo de la carpeta de la principal. Con la ruta calculada
    desde la carpeta de la pestana, el hilo quedaba vacio y despertarla arrancaba
    otra conversacion con el mismo id.
  */
  const adapter54 = createClaudeCodeAdapter();
  const agents54 = new AgentRegistry([adapter54]);
  const mainCwd = path.join(root, 'proyecto-54');
  const branchCwd = path.join(root, 'proyecto-54.worktrees', 'rama');
  await mkdir(mainCwd, { recursive: true });
  await mkdir(branchCwd, { recursive: true });
  const sessionId = '54545454-5454-4545-8545-545454545454';
  const file = sessionFilePath(mainCwd, sessionId);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, userLine('u1', mainCwd, 'hola') + assistantLine('a1', 'claude-opus-5', 5000));
  check('54.3 el fixture: la carpeta de la rama no tiene archivo propio', !existsSync(sessionFilePath(branchCwd, sessionId)));

  check('54.3 el archivo donde se calcula, si esta ahi', (await findSessionFile(mainCwd, sessionId)) === file);
  check('54.3 desde la carpeta de la rama, el de la principal', (await findSessionFile(branchCwd, sessionId)) === file);
  check('54.3 un id que no esta en ningun lado es null', (await findSessionFile(branchCwd, 'abababab-0000-4000-8000-000000000000')) === null);
  check('54.3 un id que no es un id no arma ninguna ruta', (await findSessionFile(mainCwd, `..${path.sep}x`)) === null && (await findSessionFile(mainCwd, '')) === null);
  check('54.3 sin carpeta no se busca: la copia propia la da por sin origen, como antes (C6)', (await findSessionFile('', sessionId)) === null);
  check('54.4 exists ve la conversacion que se mudo: al despertar se retoma, no se arranca otra',
    (await adapter54.history.exists(branchCwd, sessionId)) === true);

  // Dos del mismo id en dos carpetas ajenas: gana el que la CLI escribio ultimo.
  const twinId = '54545454-0000-4545-8545-000000000002';
  const olderTwin = path.join(sessionsRoot(), 'D--vieja', `${twinId}.jsonl`);
  const newerTwin = path.join(sessionsRoot(), 'D--nueva', `${twinId}.jsonl`);
  await mkdir(path.dirname(olderTwin), { recursive: true });
  await mkdir(path.dirname(newerTwin), { recursive: true });
  await writeFile(olderTwin, userLine('u1', mainCwd, 'vieja'));
  await writeFile(newerTwin, userLine('u1', mainCwd, 'nueva'));
  await utimes(olderTwin, new Date(1_000_000), new Date(1_000_000));
  await utimes(newerTwin, new Date(2_000_000), new Date(2_000_000));
  check('54.3 con dos del mismo id, el mas reciente', (await findSessionFile(branchCwd, twinId)) === newerTwin);

  // El seguidor de la pestana ya mudada lee el archivo de la principal.
  const moved = adapter54.history.follow({ cwd: branchCwd, sessionId });
  await moved.start();
  await moved.poll();
  check('54.5 la pestana en la rama lee la conversacion entera, del archivo de la principal',
    moved.label === file && moved.getState() === 'live' && moved.getTail(10).events.length === 2, `${moved.label} ${moved.getState()}`);

  // La pestana que se muda: el mismo archivo, sin reabrirlo.
  const kept = adapter54.history.follow({ cwd: mainCwd, sessionId }, { keepOpen: true });
  await kept.start();
  await kept.poll();
  check('54.6 retarget a la carpeta de la rama: el mismo archivo se sigue', (await kept.retarget(branchCwd)) === true && kept.label === file);
  await appendFile(file, userLine('u2', branchCwd, 'desde la rama') + assistantLine('a2', 'claude-opus-5', 6000));
  const afterMove = await kept.poll();
  check('54.6 y lo que la CLI escribe despues se lee', afterMove.added.length >= 2, String(afterMove.added.length));
  const ownFile = sessionFilePath(path.join(root, 'proyecto-54-otra'), sessionId);
  await mkdir(path.dirname(ownFile), { recursive: true });
  await writeFile(ownFile, userLine('u1', mainCwd, 'otra copia'));
  check('54.6 a una carpeta con su propio archivo de ese id, no: hace falta otro seguidor',
    (await kept.retarget(path.join(root, 'proyecto-54-otra'))) === false && kept.label === file);
  await rm(ownFile);
  await kept.close?.();

  // El hub: la pestana cambia de carpeta y sigue el mismo archivo sin pedir otro seguidor.
  const descriptor54 = descriptorOf('t-54', { cwd: mainCwd, sessionId });
  let onSession = null;
  const terminals54 = {
    get: (terminalId) => (terminalId === 't-54' ? descriptor54 : null),
    on: (event, listener) => {
      if (event === 'session') onSession = listener;
    },
    launchedAtOf: () => null,
  };
  let follows = 0;
  let retargeted = null;
  const realFollow = adapter54.history.follow.bind(adapter54.history);
  adapter54.history.follow = (target, options) => {
    follows += 1;
    const follower = realFollow(target, options);
    const realRetarget = follower.retarget.bind(follower);
    follower.retarget = async (cwd) => {
      retargeted = await realRetarget(cwd);
      return retargeted;
    };
    return follower;
  };
  const hub54 = new ConversationHub(terminals54, agents54);
  const seen54 = recordHub(hub54);
  await hub54.subscribe('t-54');
  descriptor54.cwd = branchCwd;
  onSession?.('t-54');
  check('54.7 el hub sigue el mismo archivo desde la carpeta nueva, sin otro seguidor ni reinicio',
    (await waitFor(() => retargeted !== null)) && retargeted === true && follows === 1 && seen54.reset.length === 0,
    `${follows} seguidores, ${seen54.reset.length} reinicios, retarget ${retargeted}`);
  await appendFile(file, userLine('u3', branchCwd, 'otra vez') + assistantLine('a3', 'claude-opus-5', 7000));
  hub54.onHistoryChanged('claude-code', file);
  check('54.7 y lo nuevo llega como siempre', await waitFor(() => seen54.append.length >= 1), String(seen54.append.length));
  hub54.disposeAll();

  // Dos suscripciones a la vez a la pestana mudada (la pagina y otra ventana): la segunda espera el arranque de la primera.
  adapter54.history.follow = realFollow;
  const twice = new ConversationHub(fakeTerminals([descriptorOf('t-54b', { cwd: branchCwd, sessionId })]), agents54);
  const [firstView, secondView] = await Promise.all([twice.subscribe('t-54b'), twice.subscribe('t-54b')]);
  check('54.9 dos suscripciones a la vez: las dos ven la conversacion, ninguna "esperando"',
    firstView?.state === 'live' && secondView?.state === 'live' && firstView.events.length > 0 && secondView.events.length > 0,
    `${firstView?.state}/${firstView?.events.length} ${secondView?.state}/${secondView?.events.length}`);
  twice.disposeAll();

  // La barra: la conversacion que la app mudo va en su rama, y se retoma ahi.
  const { SessionIndex: Index54 } = await import('../src/session-index.ts');
  const links54 = {
    sessionLink: async (cwd) =>
      cwd === branchCwd ? { mainCwd, worktree: { branch: 'rama', exists: true, reopenable: false } } : null,
    isGitRepo: async () => true,
  };
  const placedIndex = new Index54(agents54, undefined, undefined, {
    ...links54,
    movedTo: (agent, id) => (agent === 'claude-code' && id === sessionId ? branchCwd : null),
  });
  await placedIndex.scan();
  const placedRow = placedIndex.getProjects().flatMap((project) => project.sessions.map((session) => ({ project, session })))
    .find(({ session }) => session.sessionId === sessionId);
  check('54.8 la barra la muestra en la rama, dentro de su proyecto',
    placedRow?.session.cwd === branchCwd && placedRow.session.worktree?.branch === 'rama' && placedRow.project.cwd === mainCwd,
    JSON.stringify({ cwd: placedRow?.session.cwd, branch: placedRow?.session.worktree?.branch, project: placedRow?.project.cwd }));
  check('54.8 y retomarla la abre en la rama', placedIndex.find('claude-code', sessionId)?.cwd === branchCwd);
  const plainIndex = new Index54(agents54, undefined, undefined, links54);
  await plainIndex.scan();
  check('54.8 sin la anotacion, donde la ubica su archivo (como antes)', plainIndex.find('claude-code', sessionId)?.cwd === mainCwd);

  // Hito 62: la que nacio en una rama y volvio a la principal va en la principal, sin rama, y se retoma ahi.
  const bornId = '62626262-6262-4626-8626-626262626262';
  const bornCwd = path.join(root, 'proyecto-54.worktrees', 'quitada');
  const bornFile = sessionFilePath(bornCwd, bornId);
  await mkdir(path.dirname(bornFile), { recursive: true });
  await writeFile(bornFile, userLine('u1', bornCwd, 'nacio en la rama') + assistantLine('a1', 'claude-opus-5', 5000));
  const links62 = {
    sessionLink: async (cwd) =>
      cwd === branchCwd
        ? { mainCwd, worktree: { branch: 'rama', exists: true, reopenable: false, returnable: false } }
        : cwd === bornCwd
          ? { mainCwd, worktree: { branch: 'quitada', exists: false, reopenable: true, returnable: true } }
          : null,
    isGitRepo: async () => true,
  };
  const rowOf62 = (index) =>
    index.getProjects().flatMap((project) => project.sessions.map((session) => ({ project, session }))).find(({ session }) => session.sessionId === bornId);
  const stayIndex = new Index54(agents54, undefined, undefined, links62);
  await stayIndex.scan();
  const stayRow = rowOf62(stayIndex);
  check('62.1 (control) sin la anotacion, en su rama quitada, que dice que puede volver entera',
    stayRow?.session.cwd === bornCwd && stayRow.session.worktree?.exists === false && stayRow.session.worktree.returnable === true &&
      stayRow.project.cwd === mainCwd,
    JSON.stringify({ cwd: stayRow?.session.cwd, worktree: stayRow?.session.worktree }));
  const backIndex = new Index54(agents54, undefined, undefined, {
    ...links62,
    movedTo: (agent, id) => (agent === 'claude-code' && id === bornId ? mainCwd : null),
  });
  await backIndex.scan();
  const backRow = rowOf62(backIndex);
  check('62.1 la que volvio de su rama va en la principal, sin rama, y se retoma ahi',
    backRow?.session.cwd === mainCwd && backRow.session.worktree === null && backRow.project.cwd === mainCwd &&
      backIndex.find('claude-code', bornId)?.cwd === mainCwd,
    JSON.stringify({ cwd: backRow?.session.cwd, worktree: backRow?.session.worktree, project: backRow?.project.cwd }));
  stayIndex.dispose();
  backIndex.dispose();
  placedIndex.dispose();
  plainIndex.dispose();
  adapter54.history.follow = realFollow;
  agents54.disposeAll();
}

{
  // Una CLI que no declara nada: sin ciclo, sin estado y sin planes.
  let pollCount = 0;
  let noticed = [];
  let followerState = 'waiting';
  const bareFollower = {
    label: 'bare.log',
    start: async () => undefined,
    poll: async () => {
      pollCount += 1;
      const added = pollCount === 1 ? [] : [{ id: `e${pollCount}`, role: 'assistant', parts: [] }];
      if (pollCount > 1) followerState = 'live';
      return { reset: false, added, turns: [], plans: pollCount > 1 ? ['plan.md'] : [], parts: [] };
    },
    getState: () => followerState,
    getUsage: () => ({ inputTokens: 0, outputTokens: 0, contextTokens: 0, contextWindow: null, model: null }),
    getPermissionMode: () => null,
    getTail: () => ({ events: [], hasMore: false }),
    getPageBefore: () => ({ events: [], hasMore: false }),
    getPlanFiles: () => ['plan.md'],
    readImage: async () => null,
    noticeChange: (filePath) => { noticed.push(filePath); return filePath === 'bare.log'; },
  };
  const bareAdapter = {
    id: 'cli-pelada', label: 'Pelada', command: 'pelada', installUrl: 'https://example.com',
    capabilities: NO_CAPABILITIES,
    locate: async () => null, missingMessage: () => ({ key: 'raw', params: { text: 'falta' } }), launch: () => { throw new Error('no'); },
    environment: (base) => ({ env: { ...base }, notice: null }), onSpawned: () => null,
    history: {
      roots: () => [], list: async () => null, changedRefs: async () => null, item: async () => null,
      scan: async () => { throw new Error('no'); }, restored: () => undefined, exists: async () => false,
      follow: () => bareFollower, plans: null,
    },
    status: null, defaults: async () => null, protectedDirs: () => [], dispose: () => undefined,
  };
  const hub = new ConversationHub(
    fakeTerminals([descriptorOf('t-pelada', { agent: 'cli-pelada', cwd: '/p', sessionId: 's-pelada' })]),
    new AgentRegistry([bareAdapter]),
  );
  const seen = recordHub(hub);
  const snapshot = await hub.subscribe('t-pelada');
  check('sin ciclo, el snapshot no inventa un modo', snapshot?.permissionMode === null && hub.getPermissionMode('t-pelada') === null,
    String(snapshot?.permissionMode));
  check('sin planes declarados, la lista queda vacia', sameShape(snapshot?.plans, []));
  check('sin estado publicado, no hay barra de espera', snapshot?.waitingFor === null);

  hub.onHistoryChanged('claude-code', 'bare.log');
  check('un aviso del historial de otra CLI no le llega a su seguidor', noticed.length === 0, JSON.stringify(noticed));
  hub.onHistoryChanged('cli-pelada', 'otro.log');
  hub.onHistoryChanged('cli-pelada', 'bare.log');
  check('los de su CLI si, y decide el seguidor', sameShape(noticed, ['otro.log', 'bare.log']), JSON.stringify(noticed));
  check('lo que el seguidor acepta se lee', await waitFor(() => seen.state.length >= 1), `${pollCount} lecturas`);
  check('solo se leyo por el aviso aceptado', pollCount === 2, `${pollCount} lecturas`);
  check('el append sale con modo null', seen.append.length === 1 && seen.append[0][3] === null, JSON.stringify(seen.append));
  check('sin ciclo no se avisa ningun modo', seen.mode.length === 0, JSON.stringify(seen.mode));
  check('sin planes declarados no se avisan planes aunque el seguidor los nombre', seen.plans.length === 0);
  check('ni se lee un plan', (await hub.readPlan('t-pelada', 'plan.md')) === null);
  hub.disposeAll();
}

// ---------------------------------------------------------------------------
// 7. Proyectos: agrupar sesiones por cwd
// ---------------------------------------------------------------------------

const { buildProjects, migrateIndexCache, SessionIndex } = await import('../src/session-index.ts');

{
  const indexed = ({ id, group, cwd = null, at = 1, agent = 'claude-code' }) => ({
    agent,
    ref: `/historial/${group}/${id}.jsonl`,
    group,
    cwd,
    summary: {
      agent, sessionId: id, cwd: cwd ?? '', title: id, titleSource: 'first-message',
      updatedAt: at, sizeBytes: 1, archived: false,
    },
  });
  const ids = (project) => project.sessions.map((s) => s.sessionId).join(',');

  const same = buildProjects([
    indexed({ id: 'a', group: 'g1', cwd: 'D:\\Agent Explorer', at: 5 }),
    indexed({ id: 'c', group: 'g1', at: 7 }),
    indexed({ id: 'b', group: 'g2', cwd: 'd:\\agent explorer\\', at: 9 }),
  ], 'win32');
  check('win32: mismo cwd con otra mayuscula y barra final es un proyecto',
    same.length === 1 && same[0].key === 'd:\\agent explorer', JSON.stringify(same.map((p) => p.key)));
  check('el cwd que se muestra es el primero visto', same[0]?.cwd === 'D:\\Agent Explorer', same[0]?.cwd);
  check('una sesion sin cwd cae en el proyecto de su grupo', same[0]?.sessions.some((s) => s.sessionId === 'c'));
  check('sesiones de la mas reciente a la mas vieja, y la ultima actividad es la mayor',
    ids(same[0]) === 'b,c,a' && same[0].lastActivityAt === 9 && same[0].fallbackName === '', ids(same[0]));

  const late = buildProjects([
    indexed({ id: 'n', group: 'g' }),
    indexed({ id: 'm', group: 'g', cwd: '/p' }),
  ], 'linux');
  check('el cwd del grupo vale aunque aparezca despues de la sesion que no lo trae',
    late.length === 1 && late[0].key === '/p' && late[0].cwd === '/p', JSON.stringify(late));

  const unknown = buildProjects([indexed({ id: 'x', group: 'D--sin-cwd' })], 'win32');
  check('un grupo sin ningun cwd: key unknown y el grupo como nombre',
    unknown.length === 1 && unknown[0].key === 'unknown:claude-code:D--sin-cwd' &&
    unknown[0].fallbackName === 'D--sin-cwd' && unknown[0].cwd === '', JSON.stringify(unknown));

  const apart = buildProjects([indexed({ id: 'x', group: 'g1' }), indexed({ id: 'y', group: 'g2' })], 'win32');
  check('dos grupos sin cwd no se juntan', apart.length === 2);

  const slugTwins = buildProjects([
    indexed({ id: 'x', group: 'D--Mi-App', cwd: 'D:\\Mi App' }),
    indexed({ id: 'y', group: 'D--Mi-App', cwd: 'D:\\Mi-App' }),
  ], 'win32');
  check('"D:\\Mi App" y "D:\\Mi-App" en la misma carpeta son dos proyectos (cambio aceptado R3)',
    slugTwins.length === 2 && slugTwins.map((p) => p.cwd).join('|') === 'D:\\Mi App|D:\\Mi-App', JSON.stringify(slugTwins.map((p) => p.cwd)));

  const linuxCase = buildProjects([
    indexed({ id: 'x', group: 'g1', cwd: '/P' }),
    indexed({ id: 'y', group: 'g2', cwd: '/p' }),
  ], 'linux');
  check('linux: /P y /p son dos proyectos', linuxCase.length === 2);

  const perAgent = buildProjects([
    indexed({ id: 'x', group: 'g', cwd: '/p' }),
    indexed({ id: 'y', group: 'g', agent: 'fake-otra' }),
  ], 'linux');
  check('el respaldo del grupo es por CLI: otra CLI con el mismo nombre de grupo no lo hereda',
    perAgent.length === 2 && perAgent[1].key === 'unknown:fake-otra:g', JSON.stringify(perAgent.map((p) => p.key)));

  const order = buildProjects([
    indexed({ id: 'x', group: 'g1', cwd: '/b', at: 1 }),
    indexed({ id: 'y', group: 'g2', cwd: '/a', at: 50 }),
  ], 'linux');
  check('los proyectos salen en el orden en que aparecieron', order.map((p) => p.key).join(',') === '/b,/a');
}

// ---------------------------------------------------------------------------
// 56. Un proyecto que se movio de carpeta (§13.14): la barra pura
// ---------------------------------------------------------------------------

{
  const { resolveLocation, makeLocation } = await import('../src/project-locations.ts');
  const { parseProjectSummary } = shared;
  const WIN = 'win32';
  const indexed = ({ id, group = 'g', cwd = null, at = 1, agent = 'claude-code', storage = 'native' }) => ({
    agent,
    ref: `/historial/${group}/${id}.jsonl`,
    group,
    cwd,
    summary: {
      agent, sessionId: id, cwd: cwd ?? '', title: id, titleSource: 'first-message',
      updatedAt: at, sizeBytes: 1, archived: false, storage, partial: false, worktree: null,
    },
  });
  const locations = [makeLocation('D:\\MyProject', 'D:\\AWB\\MyProject', WIN, 1)];
  /** Como lo arma el indice: la ubicacion que alcanza a la carpeta, en pausa si la vieja existe otra vez. */
  const relocateWith = (list, paused = new Set()) => (cwd) => {
    const resolved = resolveLocation(cwd, list, WIN, 'C:\\Users\\yo');
    if (resolved === null) return null;
    const isPaused = paused.has(resolved.location.fromKey);
    return { cwd: isPaused ? cwd : resolved.cwd, from: resolved.location.from, to: resolved.location.to, paused: isPaused };
  };
  const keyOf = (folder) => normalizeCwdKey(folder, WIN);
  const rowIds = (project) => project?.sessions.map((s) => s.sessionId).join(',');
  const none = () => null;

  const projects = buildProjects([
    indexed({ id: 'a', cwd: 'D:\\MyProject', at: 5 }),
    indexed({ id: 'b', cwd: 'D:\\MyProject\\web', at: 4 }),
    indexed({ id: 'c', cwd: 'D:\\AWB\\MyProject', at: 9 }),
    indexed({ id: 'd', cwd: 'D:\\Otro', at: 1 }),
    indexed({ id: 'e', cwd: 'D:\\MyProject2', at: 2 }),
  ], WIN, none, relocateWith(locations));
  const byProject = (key) => projects.find((p) => p.key === key);
  const main = byProject(keyOf('D:\\AWB\\MyProject'));
  const web = byProject(keyOf('D:\\AWB\\MyProject\\web'));

  check('56.1 el historial de la carpeta vieja y las sesiones nuevas de la nueva son un solo proyecto, de la mas reciente a la mas vieja',
    main !== undefined && rowIds(main) === 'c,a' && main.cwd === 'D:\\AWB\\MyProject' && main.lastActivityAt === 9, JSON.stringify(projects.map((p) => [p.key, rowIds(p)])));
  check('56.1 una subcarpeta con historial va con su proyecto y conserva su resto',
    web !== undefined && rowIds(web) === 'b' && web.cwd === 'D:\\AWB\\MyProject\\web', JSON.stringify(web));
  check('56.1 lo que no es del proyecto queda donde estaba: D:\\Otro y D:\\MyProject2',
    byProject(keyOf('D:\\Otro')) !== undefined && byProject(keyOf('D:\\MyProject2')) !== undefined && projects.length === 4, JSON.stringify(projects.map((p) => p.key)));
  check('56.2 la fila conserva la carpeta con la que su CLI la encuentra, y dice que es la anterior',
    main?.sessions.find((s) => s.sessionId === 'a')?.cwd === 'D:\\MyProject' && main.sessions.find((s) => s.sessionId === 'a')?.relocated === true &&
    web?.sessions[0]?.cwd === 'D:\\MyProject\\web' && web.sessions[0].relocated === true);
  check('56.2 las filas que no se movieron no llevan la marca, ni siquiera en false',
    !('relocated' in (main?.sessions.find((s) => s.sessionId === 'c') ?? { relocated: 1 })) &&
    projects.filter((p) => p !== main && p !== web).every((p) => p.sessions.every((s) => !('relocated' in s))));
  check('56.3 el proyecto dice de donde vienen sus conversaciones: la carpeta anterior, la nueva y cuantas',
    JSON.stringify(main?.relocations) === JSON.stringify([{ from: 'D:\\MyProject', to: 'D:\\AWB\\MyProject', sessions: 1, paused: false }]) &&
    JSON.stringify(web?.relocations) === JSON.stringify([{ from: 'D:\\MyProject', to: 'D:\\AWB\\MyProject', sessions: 1, paused: false }]) &&
    byProject(keyOf('D:\\Otro'))?.relocations === undefined, JSON.stringify(main?.relocations));

  // Una ubicacion con la carpeta vieja otra vez en disco: en pausa, el historial vuelve a su carpeta.
  const paused = buildProjects([
    indexed({ id: 'a', cwd: 'D:\\MyProject', at: 5 }),
    indexed({ id: 'b', cwd: 'D:\\MyProject\\web', at: 4 }),
  ], WIN, none, relocateWith(locations, new Set([keyOf('D:\\MyProject')])));
  check('56.4 en pausa: las sesiones quedan en su carpeta, sin marca, y el proyecto lo avisa',
    paused.map((p) => p.key).sort().join('|') === [keyOf('D:\\MyProject'), keyOf('D:\\MyProject\\web')].sort().join('|') &&
    paused.every((p) => p.sessions.every((s) => !('relocated' in s))) &&
    JSON.stringify(paused.find((p) => p.cwd === 'D:\\MyProject')?.relocations) === JSON.stringify([{ from: 'D:\\MyProject', to: 'D:\\AWB\\MyProject', sessions: 1, paused: true }]),
    JSON.stringify(paused));

  // Una rama aparte de la PC anterior, ya sin carpeta: cae en su principal, que se movio.
  const branchLink = (cwd) => (cwd === 'D:\\MyProject.worktrees\\rama'
    ? { mainCwd: 'D:\\MyProject', worktree: { branch: 'rama', exists: false, reopenable: false } } : null);
  const withBranch = buildProjects([
    indexed({ id: 'r', cwd: 'D:\\MyProject.worktrees\\rama', at: 6 }),
    indexed({ id: 'a', cwd: 'D:\\MyProject', at: 5 }),
  ], WIN, branchLink, relocateWith(locations));
  const branchRow = withBranch[0]?.sessions.find((s) => s.sessionId === 'r');
  check('56.5 la sesion de una rama quitada va al proyecto de su principal ya movida, como rama quitada y como movida',
    withBranch.length === 1 && withBranch[0].cwd === 'D:\\AWB\\MyProject' && branchRow?.worktree?.branch === 'rama' && branchRow.worktree.exists === false &&
    branchRow.relocated === true && branchRow.cwd === 'D:\\MyProject.worktrees\\rama' &&
    JSON.stringify(withBranch[0].relocations) === JSON.stringify([{ from: 'D:\\MyProject', to: 'D:\\AWB\\MyProject', sessions: 2, paused: false }]), JSON.stringify(withBranch));

  // Sin ubicaciones todo sale como antes.
  const plain = [indexed({ id: 'a', cwd: 'D:\\MyProject', at: 5 }), indexed({ id: 'x', group: 'g2' })];
  check('56.6 sin ubicaciones, o sin la funcion, la barra es la de siempre',
    JSON.stringify(buildProjects(plain, WIN)) === JSON.stringify(buildProjects(plain, WIN, none, none)) &&
    JSON.stringify(buildProjects(plain, WIN)) === JSON.stringify(buildProjects(plain, WIN, none, relocateWith([]))));
  const input = indexed({ id: 'a', cwd: 'D:\\MyProject' });
  buildProjects([input], WIN, none, relocateWith(locations));
  check('56.6 el resumen que llega no se toca: la marca va en una copia', !('relocated' in input.summary) && input.summary.cwd === 'D:\\MyProject');
  const noCwd = buildProjects([indexed({ id: 'n', group: 'D--sin-cwd' })], WIN, none, relocateWith(locations));
  check('56.6 un grupo sin carpeta no se ubica en ningun lado', noCwd.length === 1 && noCwd[0].key === 'unknown:claude-code:D--sin-cwd' && noCwd[0].relocations === undefined);
  const viaCopy = buildProjects([indexed({ id: 'v', cwd: 'D:\\MyProject', storage: 'vault', agent: 'gemini-cli' })], WIN, none, relocateWith(locations));
  check('56.6 una fila "copia" se ubica por el mismo camino', viaCopy.length === 1 && viaCopy[0].cwd === 'D:\\AWB\\MyProject' && viaCopy[0].sessions[0].relocated === true);

  // Lo que viaja por el protocolo.
  const wire = parseProjectSummary(JSON.parse(JSON.stringify({ ...main, cwdExists: true, isGitRepo: false })));
  check('56.7 el proyecto y la marca de la fila sobreviven al protocolo',
    wire?.relocations?.length === 1 && wire.relocations[0].from === 'D:\\MyProject' && wire.relocations[0].paused === false &&
    wire.sessions.find((s) => s.sessionId === 'a')?.relocated === true && !('relocated' in (wire.sessions.find((s) => s.sessionId === 'c') ?? { relocated: 1 })), JSON.stringify(wire?.relocations));
  const oldServer = parseProjectSummary({ key: 'k', cwd: 'D:\\x', cwdExists: true, sessions: [], lastActivityAt: 1 });
  check('56.7 un servidor anterior no manda nada de esto y el proyecto se lee igual', oldServer !== null && oldServer.relocations === undefined);
  const messy = parseProjectSummary({
    key: 'k', cwd: 'D:\\x', cwdExists: true, sessions: [], lastActivityAt: 1,
    relocations: [{ from: 'D:\\a', to: 'D:\\b', sessions: 2, paused: true }, { from: '', to: 'D:\\b', sessions: 1 }, { to: 'D:\\b' }, 'x', null],
  });
  check('56.7 una carpeta anterior mal formada se descarta sin llevarse el proyecto ni las buenas',
    messy?.relocations?.length === 1 && messy.relocations[0].paused === true && messy.relocations[0].sessions === 2);
}

// ---------------------------------------------------------------------------
// 56. Un proyecto que se movio de carpeta (§13.14): el indice sobre carpetas de verdad
// ---------------------------------------------------------------------------

{
  const { ProjectLocationStore } = await import('../src/project-locations.ts');
  const { sessionIndexCachePath } = await import('../src/paths.ts');
  const { readFile: readFileFs } = await import('node:fs/promises');
  const { SessionIndex: Index56 } = await import('../src/session-index.ts');
  const adapter56 = createClaudeCodeAdapter();
  const agents56 = new AgentRegistry([adapter56]);

  const oldMain = path.join(root, 'migra', 'viejo', 'Proyecto');
  const oldWeb = path.join(oldMain, 'web');
  const newMain = path.join(root, 'migra', 'nuevo', 'Proyecto');
  const newWeb = path.join(newMain, 'web');
  // La vieja no existe en esta PC; la nueva si, con su subcarpeta.
  await mkdir(newWeb, { recursive: true });
  const ids = {
    main: '56565656-0000-4000-8000-000000000001',
    web: '56565656-0000-4000-8000-000000000002',
    own: '56565656-0000-4000-8000-000000000003',
  };
  for (const [id, cwd] of [[ids.main, oldMain], [ids.web, oldWeb], [ids.own, newMain]]) {
    const file = sessionFilePath(cwd, id);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, userLine(`u-${id.slice(-1)}`, cwd, 'hola') + assistantLine(`a-${id.slice(-1)}`, 'claude-opus-5', 1000));
  }

  const store = new ProjectLocationStore(path.join(root, 'migra', 'project-locations.json'), { log: { warn: () => undefined } });
  await store.load();
  const index = new Index56(agents56, undefined, undefined, undefined, store);
  const emitted = [];
  index.on('projects', (list, replace) => { if (replace) emitted.push(list); });
  await index.scan();

  const find = (key) => index.getProjects().find((p) => p.key === key);
  const rowIds = (project) => project?.sessions.map((s) => s.sessionId).join(',');
  const rowOf = (id) => index.getProjects().flatMap((p) => p.sessions.map((s) => ({ project: p, session: s }))).find(({ session }) => session.sessionId === id);
  const keyOld = normalizeCwdKey(oldMain, process.platform);
  const keyNew = normalizeCwdKey(newMain, process.platform);
  const keyNewWeb = normalizeCwdKey(newWeb, process.platform);

  check('56.8 sin ubicaciones, cada una en su proyecto: la vieja tachada, la nueva existe',
    find(keyOld)?.cwdExists === false && find(keyNew)?.cwdExists === true && rowIds(find(keyNew)) === ids.own && find(keyOld)?.relocations === undefined,
    JSON.stringify(index.getProjects().filter((p) => [keyOld, keyNew].includes(p.key)).map((p) => [p.key, p.cwdExists])));
  check('56.8 y sin ubicaciones, relocationOf no dice nada', index.relocationOf(oldMain) === null);

  const before = emitted.length;
  await store.set([{ from: oldMain, to: newMain }]);
  await index.refreshLocations();
  check('56.9 ubicarla vuelve a emitir la barra completa', emitted.length === before + 1, `${emitted.length - before} emisiones`);
  const merged = find(keyNew);
  check('56.9 el historial de la carpeta vieja y la sesion de la nueva son un proyecto que existe',
    merged !== undefined && merged.cwdExists === true && merged.sessions.map((s) => s.sessionId).sort().join() === [ids.main, ids.own].sort().join() && find(keyOld) === undefined,
    JSON.stringify(index.getProjects().map((p) => [p.key, p.sessions.map((s) => s.sessionId.slice(-1))])));
  check('56.9 la subcarpeta con historial va con ella, y existe',
    find(keyNewWeb)?.cwdExists === true && rowIds(find(keyNewWeb)) === ids.web);
  check('56.9 la fila conserva la carpeta vieja y esta marcada; la nueva no',
    rowOf(ids.main)?.session.cwd === oldMain && rowOf(ids.main)?.session.relocated === true && rowOf(ids.own)?.session.relocated === undefined);
  check('56.9 find() da la carpeta con la que la CLI la encuentra, no la nueva',
    index.find('claude-code', ids.main)?.cwd === oldMain && index.find('claude-code', ids.web)?.cwd === oldWeb);
  check('56.9 relocationOf da a donde va cada carpeta del historial',
    index.relocationOf(oldMain)?.cwd === newMain && index.relocationOf(oldWeb)?.cwd === newWeb && index.relocationOf(newMain) === null &&
    index.relocationOf(oldMain)?.from === oldMain && index.relocationOf(oldMain)?.to === newMain && index.relocationOf(oldMain)?.paused === false);
  check('56.9 relocationOf encuentra la carpeta aunque se escriba de otra forma',
    index.relocationOf(oldMain.toUpperCase() + path.sep)?.cwd === newMain || process.platform !== 'win32');
  const cache = JSON.parse(await readFileFs(sessionIndexCachePath(), 'utf8'));
  const cachedCwds = Object.values(cache.entries).filter((entry) => [ids.main, ids.web].includes(entry.summary.sessionId)).map((entry) => entry.cwd);
  check('56.9 la cache del indice no sabe nada de ubicaciones: sigue la carpeta del archivo', cachedCwds.length === 2 && cachedCwds.includes(oldMain) && cachedCwds.includes(oldWeb), JSON.stringify(cachedCwds));

  const placements = index.locationPlacements();
  const placed = placements.find((p) => p.sessionId === ids.main);
  check('56.10 locationPlacements: donde cae cada sesion, de que carpeta salio y si existe',
    placed?.base === oldMain && placed.baseExists === false && placed.projectKey === keyNew && placed.relocation?.to === newMain &&
    placements.find((p) => p.sessionId === ids.own)?.baseExists === true && placements.find((p) => p.sessionId === ids.own)?.relocation === null, JSON.stringify(placed));

  // La carpeta vieja vuelve a existir: la ubicacion queda en pausa y el historial vuelve a su carpeta.
  await mkdir(oldMain, { recursive: true });
  await index.refreshLocations();
  const back = find(keyOld);
  check('56.11 con la carpeta vieja otra vez en disco, el historial vuelve a ella y el proyecto avisa que la ubicacion esta en pausa',
    back?.cwdExists === true && rowIds(back) === ids.main && back.relocations?.length === 1 && back.relocations[0].paused === true &&
    back.sessions[0].relocated === undefined && index.relocationOf(oldMain) === null, JSON.stringify(back?.relocations));
  check('56.11 lo de la nueva queda solo', rowIds(find(keyNew)) === ids.own && find(keyNew)?.relocations === undefined);
  await rm(oldMain, { recursive: true, force: true });
  await index.refreshLocations();
  check('56.11 y si la vieja desaparece de nuevo, la ubicacion vuelve a aplicarse', find(keyOld) === undefined && find(keyNew)?.sessions.length === 2);

  // La carpeta nueva desaparece: el proyecto sigue junto, tachado, y dice a donde apuntaba.
  const gone = path.join(root, 'migra', 'nuevo2', 'Proyecto');
  await store.set([{ from: oldMain, to: gone }]);
  await index.refreshLocations();
  const missing = find(normalizeCwdKey(gone, process.platform));
  check('56.12 con la carpeta nueva ausente el proyecto sigue junto, tachado, con su ubicacion para cambiarla',
    missing?.cwdExists === false && missing.relocations?.[0]?.to === gone && rowIds(missing) === ids.main, JSON.stringify(missing));

  // Quitar la ubicacion: todo como al principio.
  await store.remove(store.list().map((location) => location.fromKey));
  await index.refreshLocations();
  check('56.13 sin la ubicacion, cada sesion vuelve a su carpeta y no queda rastro',
    find(keyOld)?.cwdExists === false && rowIds(find(keyOld)) === ids.main && rowIds(find(keyNew)) === ids.own &&
    index.getProjects().every((p) => p.relocations === undefined && p.sessions.every((s) => s.relocated === undefined)));

  // Con la ubicacion ya guardada, el proyecto movido sale tambien por grupo mientras se escanea: la fila
  // movida es una copia del resumen, y el grupo se reconoce por CLI e id, no por el objeto.
  await store.set([{ from: oldMain, to: newMain }]);
  const early = new Index56(agents56, undefined, undefined, undefined, store);
  const earlyPartials = [];
  early.on('projects', (list, replace) => { if (!replace) earlyPartials.push(list); });
  await early.scan();
  const partialMoved = earlyPartials.flat().find((p) => p.key === keyNew && p.sessions.some((s) => s.sessionId === ids.main && s.relocated === true));
  check('56.14 durante el escaneo el proyecto movido ya sale por grupo, con su fila marcada y su carpeta existente',
    partialMoved !== undefined && partialMoved.cwdExists === true, `${earlyPartials.length} emisiones por grupo`);
  early.dispose();

  // Un reescaneo no arrastra lo aprendido de una carpeta que ya no tiene historial.
  await index.refreshLocations();
  check('56.14 preparacion: aplicada, relocationOf da la carpeta nueva', index.relocationOf(oldMain)?.cwd === newMain);
  const { unlink: unlinkFile } = await import('node:fs/promises');
  await unlinkFile(sessionFilePath(oldMain, ids.main));
  await unlinkFile(sessionFilePath(oldWeb, ids.web));
  await index.scan();
  check('56.14 sin sesiones en la carpeta anterior, un reescaneo olvida a donde se movia',
    index.relocationOf(oldMain) === null && index.relocationOf(oldWeb) === null, JSON.stringify(index.relocationOf(oldMain)));

  index.dispose();
  agents56.disposeAll();
}

// ---------------------------------------------------------------------------
// 8. La cache del indice: v3 -> v4
// ---------------------------------------------------------------------------

{
  const p1 = path.join(root, 'cache', '.claude', 'projects', 'D--p', 's1.jsonl');
  const p2 = path.join(root, 'cache', '.claude', 'projects', 'D--q', 's2.jsonl');
  const summary = (id, extra = {}) => ({ sessionId: id, title: `t-${id}`, titleSource: 'ai', updatedAt: 10, sizeBytes: 20, ...extra });
  const v3 = {
    version: 3,
    entries: {
      [p1]: { mtimeMs: 10, sizeBytes: 20, cwd: 'D:\\p', summary: summary('s1', { archived: true }), modelIds: ['claude-opus-5[1m]'] },
      [p2]: { mtimeMs: 11, sizeBytes: 21, cwd: '', summary: summary('s2', { archived: false }) },
      '/mal-formada.jsonl': { mtimeMs: 'x', sizeBytes: 1, cwd: '', summary: summary('s3') },
    },
  };
  const migrated = migrateIndexCache(v3);
  check('v3 se migra a v4', migrated?.version === 4);
  check('las claves pasan a claude-code:<ruta> y la mal formada se descarta',
    sameShape(Object.keys(migrated?.entries ?? {}).sort(), [`claude-code:${p1}`, `claude-code:${p2}`].sort()),
    JSON.stringify(Object.keys(migrated?.entries ?? {})));
  check('una entrada v3 conserva todo, con el grupo = su carpeta y los modelIds en extra',
    sameShape(migrated?.entries[`claude-code:${p1}`], {
      agent: 'claude-code', ref: p1, group: 'D--p', mtimeMs: 10, sizeBytes: 20, cwd: 'D:\\p',
      summary: summary('s1'), extra: { modelIds: ['claude-opus-5[1m]'] },
    }), JSON.stringify(migrated?.entries[`claude-code:${p1}`]));
  check('sin modelIds, extra trae una lista vacia',
    sameShape(migrated?.entries[`claude-code:${p2}`]?.extra, { modelIds: [] }));

  const roundTrip = migrateIndexCache(JSON.parse(JSON.stringify(migrated)));
  check('v4 se lee tal cual', sameShape(roundTrip, migrated), JSON.stringify(roundTrip));

  const tampered = JSON.parse(JSON.stringify(migrated));
  tampered.entries['nope:/x.jsonl'] = { ...tampered.entries[`claude-code:${p1}`], agent: 'nope', ref: '/x.jsonl' };
  tampered.entries['claude-code:/otra-ref.jsonl'] = tampered.entries[`claude-code:${p1}`];
  const filtered = migrateIndexCache(tampered);
  check('v4: una entrada de una CLI desconocida o con la clave cambiada se descarta',
    Object.keys(filtered?.entries ?? {}).length === 2, JSON.stringify(Object.keys(filtered?.entries ?? {})));

  check('v2 no se migra', migrateIndexCache({ version: 2, entries: {} }) === null);
  check('algo que no es una cache no se migra',
    migrateIndexCache(null) === null && migrateIndexCache({ version: 3 }) === null && migrateIndexCache('x') === null);
}

// ---------------------------------------------------------------------------
// El indice sobre un historial en disco (paso 5)
// ---------------------------------------------------------------------------

{
  const { sessionIndexCachePath } = await import('../src/paths.ts');
  const { readFile, unlink } = await import('node:fs/promises');

  /**
   * La ventana que dibuja el medidor para una sesion, pidiendosela al hub como
   * lo hace la app: con el mismo registro de CLIs que usa el indice.
   */
  const hubWindow = async (agents, cwd, sessionId) => {
    const hub = new ConversationHub(fakeTerminals([descriptorOf('t-medidor', { cwd, sessionId })]), agents);
    const snapshot = await hub.subscribe('t-medidor');
    hub.disposeAll();
    return snapshot?.usage.contextWindow;
  };

  // Un home propio: lo que escribieron las secciones de arriba no entra aca.
  const idxHome = path.join(root, 'idx-home');
  await mkdir(idxHome, { recursive: true });
  process.env['HOME'] = idxHome;
  process.env['USERPROFILE'] = idxHome;
  process.env['APPDATA'] = path.join(root, 'idx-appdata');
  process.env['XDG_CONFIG_HOME'] = path.join(root, 'idx-xdg');

  async function waitForAsync(condition, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    while (!(await condition())) {
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return true;
  }
  const readCache = async () => {
    try { return JSON.parse(await readFile(sessionIndexCachePath(), 'utf8')); } catch { return null; }
  };

  /** Un adaptador real con el escaneo contado, y un gancho que corre durante cada lectura. */
  const countingAdapter = () => {
    const real = createClaudeCodeAdapter();
    // `gate`: una promesa que la lectura espera antes de leer, para tenerla en curso a proposito.
    const counter = { scans: 0, probe: () => undefined, gate: null };
    const wrapped = {
      ...real,
      history: {
        ...real.history,
        scan: async (item) => {
          counter.scans += 1;
          counter.probe();
          if (counter.gate !== null) await counter.gate;
          return real.history.scan(item);
        },
      },
    };
    return { real, wrapped, counter };
  };

  const projectA = path.join(root, 'idx', 'Proyecto A');
  const projectB = path.join(root, 'idx', 'Proyecto B');
  await mkdir(projectA, { recursive: true });
  // La misma carpeta escrita de otra forma: otra mayuscula (en Windows) y barra final.
  const otherFormA = process.platform === 'win32' ? `${projectA.toUpperCase()}\\` : `${projectA}/`;

  const ids = {
    a0: '0a0a0a0a-0000-4000-8000-000000000000',
    a1: 'a1a1a1a1-1111-4111-8111-111111111111',
    a2: 'a2a2a2a2-2222-4222-8222-222222222222',
    a4: 'a4a4a4a4-4444-4444-8444-444444444444',
    a5: 'a5a5a5a5-5555-4555-8555-555555555555',
    b1: 'b1b1b1b1-1111-4111-8111-111111111111',
    n1: 'c1c1c1c1-1111-4111-8111-111111111111',
  };
  const folderA = path.dirname(sessionFilePath(projectA, ids.a1));
  const folderB = path.dirname(sessionFilePath(projectB, ids.b1));
  const folderN = path.join(sessionsRoot(), 'carpeta-sin-cwd');
  const folderZ = path.join(sessionsRoot(), 'zz-otra-carpeta');
  const fileOf = (folder, id) => path.join(folder, `${id}.jsonl`);
  for (const folder of [folderA, folderB, folderN, folderZ]) await mkdir(folder, { recursive: true });

  // a0 no trae cwd y su nombre va primero en la carpeta (al menos en NTFS).
  await writeFile(fileOf(folderA, ids.a0), line({ type: 'ai-title', aiTitle: 'Sin cwd', sessionId: ids.a0 }));
  await writeFile(fileOf(folderA, ids.a1), userLine('u1', projectA, 'uno'));
  await writeFile(fileOf(folderA, ids.a2), userLine('u2', otherFormA, 'dos'));
  // b1 trae una respuesta sin cost-state: es la que se mide con el hub.
  await writeFile(fileOf(folderB, ids.b1), userLine('u3', projectB, 'tres') + assistantLine('a3', 'claude-opus-5', 5000));
  await writeFile(fileOf(folderN, ids.n1), line({ type: 'ai-title', aiTitle: 'Nadie sabe donde', sessionId: ids.n1 }));
  // Otra carpeta del historial con una sesion del mismo proyecto, y el unico cost-state.
  await writeFile(fileOf(folderZ, ids.a5),
    userLine('u5', projectA, 'cinco') + line({ type: 'cost-state', modelUsage: { 'claude-opus-5[1m]': {} } }));

  const keyA = normalizeCwdKey(projectA, process.platform);
  const keyB = normalizeCwdKey(projectB, process.platform);
  const keyN = 'unknown:claude-code:carpeta-sin-cwd';
  const keyTransient = `unknown:claude-code:${path.basename(folderA)}`;
  const byKey = (projects, key) => projects.find((p) => p.key === key);

  const first = countingAdapter();
  const firstAgents = new AgentRegistry([first.wrapped]);
  const index = new SessionIndex(firstAgents, { has: (id) => id === ids.a2 });
  const partials = [];
  const replaces = [];
  index.on('projects', (projects, replace) => (replace ? replaces : partials).push(projects));
  const duringScan = [];
  first.counter.probe = () => duringScan.push(index.getProjects());

  await index.scan();
  const projects = index.getProjects();
  const status = index.getStatus();
  check('el escaneo termina con todos los archivos contados',
    status.state === 'ready' && status.scannedFiles === 6 && status.totalFiles === 6, JSON.stringify(status));
  check('tres proyectos: A, B y el de la carpeta sin cwd',
    sameShape(projects.map((p) => p.key).sort(), [keyA, keyB, keyN].sort()), JSON.stringify(projects.map((p) => p.key)));

  const a = byKey(projects, keyA);
  check('A junta las dos formas del cwd, la sesion sin cwd y la de otra carpeta',
    a !== undefined && sameShape(a.sessions.map((s) => s.sessionId).sort(), [ids.a0, ids.a1, ids.a2, ids.a5].sort()),
    JSON.stringify(a?.sessions.map((s) => s.sessionId)));
  check('A existe en disco y muestra una forma de su propio cwd',
    a?.cwdExists === true && normalizeCwdKey(a.cwd, process.platform) === keyA && a.fallbackName === '', JSON.stringify(a?.cwd));
  const sessionOf = (id) => a?.sessions.find((s) => s.sessionId === id);
  check('cada sesion lleva su CLI y el cwd de su propio archivo',
    a?.sessions.every((s) => s.agent === 'claude-code') &&
    sessionOf(ids.a1)?.cwd === projectA && sessionOf(ids.a2)?.cwd === otherFormA && sessionOf(ids.a0)?.cwd === '',
    JSON.stringify(a?.sessions.map((s) => [s.sessionId.slice(0, 2), s.cwd])));
  check('las archivadas salen marcadas', sessionOf(ids.a2)?.archived === true && sessionOf(ids.a1)?.archived === false);
  check('B no existe en disco: se marca', byKey(projects, keyB)?.cwdExists === false);
  const n = byKey(projects, keyN);
  check('la carpeta sin cwd se lista con su nombre', n?.fallbackName === 'carpeta-sin-cwd' && n.cwd === '' && n.cwdExists === false);

  const partialA = partials.flat().filter((p) => p.key === keyA);
  check('se emitio por grupo antes del reemplazo final', partials.length >= 3 && replaces.length === 1, `${partials.length} parciales`);
  check('el ultimo parcial de A ya viene fusionado con las otras carpetas',
    partialA.length >= 1 && partialA[partialA.length - 1].sessions.length === 4, JSON.stringify(partialA.map((p) => p.sessions.length)));
  const snapshots = [...partials, ...duringScan];
  check('A nunca se ve tachada mientras se escanea (cwdExists antes que la sesion)',
    snapshots.flat().filter((p) => p.key === keyA).every((p) => p.cwdExists === true) && duringScan.length === 6,
    `${duringScan.length} lecturas`);
  check('ni aparece un proyecto sin cwd que un instante despues ya no existe',
    snapshots.every((batch) => batch.every((p) => p.key !== keyTransient)));

  check('agentOf de una sesion indexada', index.agentOf(ids.a1) === 'claude-code');
  check('agentOf de una que no conoce es null', index.agentOf('no-existe') === null);

  // A6: el escaneo alimenta el registro de variantes del adaptador, el mismo
  // que usan los seguidores que arma el hub. b1 no tiene cost-state propio ni
  // configuracion: lo unico que puede decir 1M es lo que aprendio el indice.
  const unlearned = createClaudeCodeAdapter();
  const unlearnedWindow = await hubWindow(new AgentRegistry([unlearned]), projectB, ids.b1);
  unlearned.dispose();
  check('sin escanear, el hub no sabe la variante: 200k', unlearnedWindow === 200000, String(unlearnedWindow));
  const learnedWindow = await hubWindow(firstAgents, projectB, ids.b1);
  check('el hub ve la variante que aprendio el indice: 1M', learnedWindow === 1000000, String(learnedWindow));
  const cacheAfterScan = await readCache();
  check('la cache se escribe en v4 con claves por CLI',
    cacheAfterScan?.version === 4 && Object.keys(cacheAfterScan.entries).length === 6 &&
    Object.keys(cacheAfterScan.entries).every((key) => key.startsWith('claude-code:')),
    JSON.stringify(Object.keys(cacheAfterScan?.entries ?? {})));
  check('y guarda lo que la CLI aprende en extra',
    sameShape(cacheAfterScan?.entries[`claude-code:${fileOf(folderZ, ids.a5)}`]?.extra, { modelIds: ['claude-opus-5[1m]'] }));

  // refreshPath: solo lo que cambio.
  first.counter.probe = () => undefined;
  first.counter.scans = 0;
  await writeFile(fileOf(folderA, ids.a4), userLine('u4', projectA, 'cuatro'));
  await index.refreshPath('claude-code', fileOf(folderA, ids.a4));
  check('refreshPath de una sesion nueva la agrega leyendo solo ese archivo',
    byKey(replaces[replaces.length - 1], keyA)?.sessions.length === 5 && first.counter.scans === 1,
    `${first.counter.scans} lecturas`);

  // Una sola relectura a la vez por archivo (§4.11.1): con el antivirus, abrir
  // una sesion larga recien cambiada tardaba 68 s, y cada aviso de la CLI dejaba
  // otra esperando en un hilo de disco. Los que llegan mientras corre se juntan.
  let openGate = () => undefined;
  first.counter.gate = new Promise((resolve) => { openGate = resolve; });
  first.counter.scans = 0;
  await writeFile(fileOf(folderA, ids.a4), userLine('u4', projectA, 'cuatro') + userLine('u5', projectA, 'cinco'));
  const burst = [1, 2, 3, 4].map(() => index.refreshPath('claude-code', fileOf(folderA, ids.a4)));
  const firstStarted = await waitFor(() => first.counter.scans === 1);
  check('SF1 cuatro avisos seguidos del mismo archivo: una sola lectura en curso',
    firstStarted && first.counter.scans === 1, `${first.counter.scans} lecturas`);
  let burstDone = false;
  void Promise.all(burst).then(() => { burstDone = true; });
  first.counter.gate = null;
  openGate();
  check('SF2 los que llegaron mientras tanto se juntan en una vuelta mas, y esperan esa vuelta',
    (await waitFor(() => burstDone)) && first.counter.scans === 2, `${first.counter.scans} lecturas`);
  await index.refreshPath('claude-code', fileOf(folderA, ids.a4));
  check('SF3 terminada, el aviso siguiente vuelve a leer', first.counter.scans === 3, `${first.counter.scans} lecturas`);

  const emitted = replaces.length;
  await index.refreshPath('claude-code', path.join(folderA, 'notas.txt'));
  check('refreshPath de algo que no es una sesion no emite nada', replaces.length === emitted);

  await unlink(fileOf(folderA, ids.a1));
  await index.refreshPath('claude-code', fileOf(folderA, ids.a1));
  check('refreshPath de una sesion borrada la saca',
    byKey(index.getProjects(), keyA)?.sessions.length === 4 && index.agentOf(ids.a1) === null);

  await mkdir(projectB, { recursive: true });
  await index.refreshPath('claude-code', fileOf(folderB, ids.b1));
  check('refreshPath vuelve a mirar si la carpeta existe', byKey(index.getProjects(), keyB)?.cwdExists === true);
  const cacheAfterRefresh = await readCache();
  check('la cache sigue a los cambios',
    cacheAfterRefresh !== null && !(`claude-code:${fileOf(folderA, ids.a1)}` in cacheAfterRefresh.entries) &&
    `claude-code:${fileOf(folderA, ids.a4)}` in cacheAfterRefresh.entries);

  // Arranque en caliente: todo sale de la cache y el adaptador aprende igual.
  const warm = countingAdapter();
  const warmAgents = new AgentRegistry([warm.wrapped]);
  const warmIndex = new SessionIndex(warmAgents);
  await warmIndex.start();
  check('en caliente el escaneo termina', await waitFor(() => warmIndex.getStatus().state === 'ready'));
  check('en caliente no se relee ningun archivo', warm.counter.scans === 0, `${warm.counter.scans} lecturas`);
  check('en caliente tambien se mira si cada carpeta existe',
    byKey(warmIndex.getProjects(), keyA)?.cwdExists === true && byKey(warmIndex.getProjects(), keyB)?.cwdExists === true);
  const warmWindow = await hubWindow(warmAgents, projectB, ids.b1);
  check('en caliente la cache le ensena la variante al hub: 1M', warmWindow === 1000000, String(warmWindow));

  // Una cache v3 de una build anterior: se migra sin reindexar y se reescribe en v4.
  const v3Entries = {};
  for (const entry of Object.values(cacheAfterRefresh.entries)) {
    v3Entries[entry.ref] = {
      mtimeMs: entry.mtimeMs, sizeBytes: entry.sizeBytes, cwd: entry.cwd,
      summary: { ...entry.summary, title: `v3 ${entry.summary.title}`, archived: false },
      modelIds: entry.extra.modelIds ?? [],
    };
  }
  await writeFile(sessionIndexCachePath(), JSON.stringify({ version: 3, entries: v3Entries }));
  const old = countingAdapter();
  const oldAgents = new AgentRegistry([old.wrapped]);
  const oldIndex = new SessionIndex(oldAgents);
  await oldIndex.start();
  check('con cache v3 el escaneo termina', await waitFor(() => oldIndex.getStatus().state === 'ready'));
  check('con cache v3 no se relee ningun archivo, y los titulos salen de ella',
    old.counter.scans === 0 && oldIndex.getProjects().every((p) => p.sessions.every((s) => s.title.startsWith('v3 '))),
    `${old.counter.scans} lecturas`);
  const oldWindow = await hubWindow(oldAgents, projectB, ids.b1);
  check('con cache v3 la variante tambien llega al hub: 1M', oldWindow === 1000000, String(oldWindow));
  check('la cache v3 se reescribe en v4', await waitForAsync(async () => (await readCache())?.version === 4));

  for (const created of [first, warm, old]) created.real.dispose();
}

// ---------------------------------------------------------------------------
// El titulo de la sesion en el tooltip de la pestana (0.5.0)
// ---------------------------------------------------------------------------

{
  const ui = await import('../../web/src/agent-ui.ts');
  const titles = ui.tabSessionTitles(
    [
      { terminalId: 't1', agent: 'claude-code', sessionId: 's1' },
      { terminalId: 't2', agent: 'claude-code', sessionId: 's2' },
      { terminalId: 't3', agent: null, sessionId: '' },
      { terminalId: 't4', agent: 'codex', sessionId: 's1' },
      { terminalId: 't5', agent: 'codex', sessionId: '' },
      { terminalId: 't6', agent: 'claude-code', sessionId: 'no-esta' },
    ],
    [
      { agent: 'claude-code', sessionId: 's1', title: 'Mejoras de interfaz', titleSource: 'ai' },
      { agent: 'claude-code', sessionId: 's2', title: 'Sesion sin titulo', titleSource: 'none' },
      { agent: 'codex', sessionId: 's1', title: 'Otra CLI, el mismo id', titleSource: 'first-message' },
    ],
  );
  check('tooltip: cada pestaña con el título de su sesión, buscada por CLI e id',
    titles.get('t1') === 'Mejoras de interfaz' && titles.get('t4') === 'Otra CLI, el mismo id', JSON.stringify([...titles]));
  check('tooltip: sin título la consola, la sesión sin título, la que no descubrió su id y la que el índice no conoce',
    titles.size === 2 && !titles.has('t2') && !titles.has('t3') && !titles.has('t5') && !titles.has('t6'));
  const { tabTooltip, defaultTabLabel, tabName, tabPlace, tabRenameDraft } = await import('../../web/src/TabBar.tsx');
  // 15-12-2026: el título primero, en su línea; la carpeta ya la dice el color de la pestaña.
  check('tooltip: primero el título, después el cwd, y el estado al final',
    tabTooltip('D:\\Agent Explorer', 'Mejoras de interfaz', 'activa') === 'Mejoras de interfaz\nD:\\Agent Explorer\nactiva' &&
      tabTooltip('D:\\Agent Explorer', undefined, 'activa') === 'D:\\Agent Explorer\nactiva' &&
      tabTooltip('D:\\Agent Explorer', '', 'activa') === 'D:\\Agent Explorer\nactiva');
  check('tooltip: la línea de la rama va después del cwd y antes del estado',
    tabTooltip('D:\\Agent Explorer', 'Mejoras', 'activa', 'Rama develop') === 'Mejoras\nD:\\Agent Explorer\nRama develop\nactiva');

  // La etiqueta: el nombre (el del usuario o el título) primero y después la carpeta.
  const tab = { label: '', cwd: 'D:\\Proyectos\\tienda', worktree: null, resumed: false };
  check('etiqueta: el título de la conversación y después la carpeta',
    defaultTabLabel(tab, 'Arreglar el pago') === 'Arreglar el pago · tienda', defaultTabLabel(tab, 'Arreglar el pago'));
  check('etiqueta: sin título, la carpeta sola, como antes',
    defaultTabLabel(tab, undefined) === 'tienda' && defaultTabLabel(tab) === 'tienda' && tabName(tab, '') === null);
  check('etiqueta: el nombre que le puso el usuario gana al título',
    defaultTabLabel({ ...tab, label: 'Pagos' }, 'Arreglar el pago') === 'Pagos · tienda' && tabName({ ...tab, label: 'Pagos' }, undefined) === 'Pagos');
  check('etiqueta: en una rama aparte, la carpeta del proyecto; retomada, con ↩',
    tabPlace({ ...tab, cwd: 'D:\\Proyectos\\tienda.worktrees\\pago', worktree: { linked: true, mainCwd: 'D:\\Proyectos\\tienda', branch: 'pago' } }) === 'tienda' &&
      tabPlace({ ...tab, resumed: true }) === 'tienda ↩');
  check('renombrar empieza con el nombre que tiene: el del usuario, el título o la carpeta',
    tabRenameDraft({ ...tab, label: 'Pagos' }, 'Arreglar el pago') === 'Pagos' && tabRenameDraft(tab, 'Arreglar el pago') === 'Arreglar el pago' &&
      tabRenameDraft(tab, undefined) === 'tienda');
}

// ---------------------------------------------------------------------------
// El esfuerzo del combo es el del proceso de ahora (11-10-2026, §5.4)
// ---------------------------------------------------------------------------

{
  const { effortInUse } = await import('../../web/src/agent-ui.ts');
  // Ayer se trabajo en maximo; hoy la CLI se volvio a abrir en el instante 5 000.
  const yesterday = [
    { at: 1_000, effort: 'high' },
    { at: 2_000, effort: null },
    { at: 3_000, effort: 'max' },
    { at: 3_500, effort: null },
  ];
  check('esfuerzo: sin proceso (dormida, terminada o servidor anterior) vale el ultimo del archivo',
    effortInUse(yesterday, undefined, null) === 'max');
  check('esfuerzo: con la CLI recien abierta, el de la corrida anterior no cuenta — el combo cae a la configuracion',
    effortInUse(yesterday, undefined, 5_000) === null);
  check('esfuerzo: no se busca mas atras un valor todavia mas viejo',
    effortInUse([{ at: 1_000, effort: 'low' }, { at: 3_000, effort: 'max' }], undefined, 2_000) === 'max' &&
      effortInUse([{ at: 1_000, effort: 'low' }, { at: 3_000, effort: 'max' }], undefined, 3_001) === null);
  check('esfuerzo: la primera respuesta del proceso nuevo vuelve a mandar, aunque despues haya lineas sin esfuerzo',
    effortInUse([...yesterday, { at: 5_200, effort: 'xhigh' }, { at: 5_300, effort: null }], undefined, 5_000) === 'xhigh');
  check('esfuerzo: lo que la CLI publica en el acto gana siempre',
    effortInUse(yesterday, 'medium', 5_000) === 'medium' && effortInUse([], 'low', null) === 'low');
  check('esfuerzo: sin ningun evento que lo diga, null',
    effortInUse([], undefined, 5_000) === null && effortInUse([{ at: 6_000, effort: null }], null, 5_000) === null);
}

adapter.dispose();
await rm(root, { recursive: true, force: true });
console.log(failures === 0 ? '\nTODO OK' : `\n${failures} FALLO(S)`);
process.exit(failures === 0 ? 0 : 1);
