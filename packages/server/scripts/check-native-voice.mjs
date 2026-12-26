import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseAgentCapabilities, parseServerMessage } from '@agent-workbench/shared';
import { NativeVoiceController } from '../src/native-voice.ts';
import { createPtyScreen } from '../src/pty-screen.ts';
import {
  DICTATION_TIMING,
  FOLLOW_POLL_MS,
  HOLD_TIMING,
  boxText,
  cancelHeld,
  dictationBusy,
  followDictation,
  holdState,
  partialOf,
  spacesBeforeCursor,
  takeDictation,
  takeHeldDictation,
  undoHold,
  watchHold,
} from '../src/voice-dictation.ts';
import {
  CALL_TIMING,
  callIsLive,
  collectCommandDictation,
  endCommandDictation,
  followCall,
  voiceCommandBlocker,
} from '../src/voice-command.ts';
import { CODEX_MENU_SCREENS } from './fixtures/codex-menu-screens.mjs';
import * as codexCalls from './fixtures/codex-voice-screens.mjs';
import { CODEX_DIALOG_SCREENS, CODEX_FOOTER_SCREENS } from './fixtures/codex-footer-screens.mjs';
import * as focusedBox from './fixtures/focused-box-screens.mjs';
import * as calls from './fixtures/voice-call-screens.mjs';
import * as live from './fixtures/voice-live-screens.mjs';
import * as offScreens from './fixtures/voice-off-screens.mjs';
import * as screens from './fixtures/voice-screens.mjs';
import { voiceSetupFor } from '../../web/src/agent-ui.ts';
import {
  HOLD_TO_TALK_MS,
  SpaceHoldGesture,
  acceptsPartial,
  actionSlots,
  composerButtons,
  dictationInsertion,
  dictationPreview,
  endNotice,
  isHoldControl,
  nextHangUps,
  shownVoice,
  spaceHoldMode,
  typedSpaceRange,
  voiceAfterOrder,
  voiceNoticeMs,
} from '../../web/src/composer-voice.ts';
import { formatTerminalSize, parseTerminalSize, recallTerminalSize, rememberTerminalSize } from '../../web/src/terminal-size.ts';
import { readClaudeCodeBox } from '../src/agents/claude-code/queue-edit.ts';
import { readClaudeCodeBoxWindow, readClaudeCodeVoiceBox } from '../src/agents/claude-code/voice-box.ts';
import {
  CLAUDE_CODE_NATIVE_VOICE,
  CLAUDE_CODE_VOICE_DICTATION,
  CLAUDE_CODE_VOICE_STARTUP_DIALOG,
  claudeCapabilitiesForVersion,
  supportsClaudeNativeVoiceVersion,
} from '../src/agents/claude-code/index.ts';
import {
  ANTIGRAVITY_NATIVE_VOICE,
  ANTIGRAVITY_VOICE_CALL,
  ANTIGRAVITY_VOICE_DICTATION,
  antigravityCapabilitiesForVersion,
  supportsNativeVoiceVersion,
} from '../src/agents/antigravity/index.ts';
import {
  CODEX_NATIVE_VOICE,
  codexCapabilitiesForVersion,
  createCodexAdapter,
  supportsCodexNativeVoiceVersion,
} from '../src/agents/codex/index.ts';
import { CODEX_VOICE_CALL } from '../src/agents/codex/voice-call.ts';

const claude = { defaultMode: 'dictation', modes: [{ mode: 'dictation', control: 'claude-hold-space' }] };
const antigravity = {
  defaultMode: 'dictation',
  modes: [
    { mode: 'dictation', control: 'antigravity-dictation' },
    { mode: 'live', control: 'antigravity-live' },
  ],
};
const codex = { defaultMode: 'live', modes: [{ mode: 'live', control: 'codex-live-f8' }] };

assert.deepEqual(CLAUDE_CODE_NATIVE_VOICE, claude);
assert.deepEqual(ANTIGRAVITY_NATIVE_VOICE, antigravity);
assert.deepEqual(CODEX_NATIVE_VOICE, codex);
assert.equal(CLAUDE_CODE_VOICE_STARTUP_DIALOG.test('Allow external CLAUDE.md file imports?'), true);
assert.equal(supportsClaudeNativeVoiceVersion('2.1.317'), false);
assert.equal(supportsClaudeNativeVoiceVersion('Claude Code 2.1.318'), true);
assert.equal(supportsClaudeNativeVoiceVersion('2.1.319'), true);
assert.equal(supportsClaudeNativeVoiceVersion(null), false);
assert.equal(supportsNativeVoiceVersion('1.4.9'), false);
assert.equal(supportsNativeVoiceVersion('1.5.0'), true);
assert.equal(supportsCodexNativeVoiceVersion('codex-cli 0.165.0'), false);
assert.equal(supportsCodexNativeVoiceVersion('codex-cli 0.166.0'), true);
assert.deepEqual(parseAgentCapabilities({ nativeVoice: claude }).nativeVoice, claudeCapabilitiesForVersion('2.1.319').nativeVoice);
assert.equal(antigravityCapabilitiesForVersion('1.4.9', false).nativeVoice, undefined);
assert.equal(codexCapabilitiesForVersion('0.165.0').nativeVoice, undefined);
assert.deepEqual(parseAgentCapabilities({ nativeVoice: codex }).nativeVoice, codex);

const writes = [];
const alive = new Set(['claude', 'agy', 'codex']);
const capabilities = new Map([
  ['claude', claude],
  ['agy', antigravity],
  ['codex', codex],
]);
let repeated;
let intervalMs = 0;
let timerStopped = false;
/** Las voces que arrancaron con un comando, y como darlas por terminadas. */
const followed = [];
const controller = new NativeVoiceController({
  capabilityOf: (terminalId) => capabilities.get(terminalId) ?? null,
  isAlive: (terminalId) => alive.has(terminalId),
  write: (terminalId, data) => { writes.push([terminalId, data]); return alive.has(terminalId); },
  repeatEvery: (callback, ms) => { repeated = callback; intervalMs = ms; return 'timer'; },
  stopRepeating: (timer) => { assert.equal(timer, 'timer'); timerStopped = true; },
  followCommand: (terminalId, voice) => new Promise((resolve) => { followed.push([terminalId, voice, resolve]); }),
});
const socketA = {};
const socketB = {};

assert.equal(await controller.start('claude', socketA, 'dictation'), true);
assert.deepEqual(writes.splice(0), [['claude', ' ']]);
assert.equal(intervalMs, 35);
repeated();
assert.deepEqual(writes.splice(0), [['claude', ' ']]);
assert.equal(controller.stop('claude', socketB, 'dictation'), false);
assert.equal(controller.stop('claude', socketA, 'dictation'), true);
assert.equal(timerStopped, true);
assert.deepEqual(writes.splice(0), []);
repeated();
assert.deepEqual(writes.splice(0), []);
assert.equal(await controller.start('claude', socketA, 'dictation'), true);
assert.deepEqual(writes.splice(0), [['claude', ' ']]);
controller.releaseSocket(socketA);
assert.equal(controller.isActive('claude'), false);
assert.deepEqual(writes.splice(0), [['claude', '\u001b']]);
assert.equal(await controller.start('claude', socketA, 'dictation'), true);
assert.deepEqual(writes.splice(0), [['claude', ' ']]);
assert.equal(controller.stop('claude', socketA, 'dictation', true), true);
assert.deepEqual(writes.splice(0), [['claude', '\u001b']]);

assert.equal(await controller.start('agy', socketA, 'dictation', async () => false), false);
assert.equal(controller.isActive('agy'), false);
assert.deepEqual(writes.splice(0), []);
// La voz de Antigravity y la de Codex arrancan de una vez, y lo que las termina no lo escribe el controlador: es de quien
// mira la pantalla. Con F8 a ciegas, colgar una charla de Codex que ya se habia cortado abria otra (23-12-2026).
for (const [tab, mode, command, leave, order] of [
  ['agy', 'dictation', '/voice dictate\r', () => controller.stop('agy', socketA, 'dictation'), 'stop'],
  ['agy', 'dictation', '/voice dictate\r', () => controller.stop('agy', socketA, 'dictation', true), 'cancel'],
  ['agy', 'live', '/voice live\r', () => controller.stop('agy', socketA, 'live'), 'stop'],
  ['agy', 'live', '/voice live\r', () => controller.releaseSocket(socketA), 'cancel'],
  ['codex', 'live', '\u001b[19~', () => controller.stop('codex', socketA, 'live'), 'stop'],
  ['codex', 'live', '\u001b[19~', () => controller.releaseSocket(socketA), 'cancel'],
]) {
  assert.equal(await controller.start(tab, socketA, mode), true);
  assert.deepEqual(writes.splice(0), [[tab, command]]);
  assert.equal(await controller.start(tab, socketB, mode), false, 'otra ventana no arranca una encima');
  const [terminalId, voice, over] = followed.pop();
  assert.deepEqual([terminalId, voice.owner, voice.mode, voice.order], [tab, socketA, mode, null]);
  leave();
  assert.equal(voice.order, order);
  controller.releaseSocket(socketA);
  assert.equal(voice.order, order, 'vale la primera orden');
  assert.deepEqual(writes.splice(0), [], 'ni una tecla');
  assert.equal(controller.isActive(tab), true, 'sigue hasta que se la vea terminar');
  assert.equal(await controller.start(tab, socketA, mode), false, 'y mientras tanto no arranca otra');
  over();
  await Promise.resolve();
  assert.equal(controller.isActive(tab), false);
}

// Una charla que ya estaba abierta en la CLI no se vuelve a pedir (con F8 se colgaria): se la sigue como a cualquiera.
for (const tab of ['agy', 'codex']) {
  assert.equal(await controller.start(tab, socketA, 'live', async () => 'running'), true);
  assert.deepEqual(writes.splice(0), [], 'no se escribe nada');
  const [terminalId, , over] = followed.pop();
  assert.equal(terminalId, tab);
  over();
  await Promise.resolve();
}
// Cerrar la pestana no escribe nada: el proceso muere y con el su microfono (medido, 0,14 s).
assert.equal(await controller.start('codex', socketA, 'live'), true);
assert.deepEqual(writes.splice(0), [['codex', '\u001b[19~']]);
controller.releaseTerminal('codex');
assert.deepEqual(writes.splice(0), []);
assert.equal(controller.isActive('codex'), false);
followed.length = 0;
assert.equal(await controller.start('not-supported', socketA, 'live'), false);
assert.equal(controller.isActive('not-supported'), false);

let enterGuard;
let releaseGuard;
const guardEntered = new Promise((resolve) => { enterGuard = resolve; });
const guardGate = new Promise((resolve) => { releaseGuard = resolve; });
const pendingStart = controller.start('agy', socketA, 'dictation', async () => {
  enterGuard();
  return await guardGate;
});
await guardEntered;
assert.equal(controller.stop('agy', socketA, 'dictation'), true);
releaseGuard(true);
assert.equal(await pendingStart, false);
assert.deepEqual(writes.splice(0), []);
controller.dispose();

// ---------------------------------------------------------------------------
// El controlador dice si lo que se detuvo estaba grabando: solo entonces hay un dictado que recoger (§5.3.3)
// ---------------------------------------------------------------------------

{
  const stopWrites = [];
  const stopController = new NativeVoiceController({
    capabilityOf: (terminalId) => (terminalId === 'claude' ? claude : null),
    isAlive: () => true,
    write: (terminalId, data) => { stopWrites.push([terminalId, data]); return true; },
    followCommand: () => assert.fail('una tecla mantenida no se sigue asi'),
  });
  const owner = {};
  assert.equal(stopController.stopRecording('claude', owner, 'dictation'), 'none', 'sin sesion no hay nada que recoger');
  assert.equal(await stopController.start('claude', owner, 'dictation'), true);
  assert.equal(stopController.stopRecording('claude', {}, 'dictation'), 'none', 'otro socket no detiene la grabacion');
  assert.equal(stopController.stopRecording('claude', owner, 'live'), 'none', 'ni con otro modo');
  assert.equal(stopController.stopRecording('claude', owner, 'dictation'), 'recorded', 'grabando: hay un dictado que recoger');
  assert.equal(stopController.isActive('claude'), false);
  assert.equal(await stopController.start('claude', owner, 'dictation'), true);
  assert.equal(stopController.stopRecording('claude', owner, 'dictation', true), 'cancelled', 'cancelado: no hay nada que recoger');
  assert.equal(stopController.stop('claude', owner, 'dictation'), false, 'stop sigue diciendo si habia algo');

  let openGate;
  const gate = new Promise((resolve) => { openGate = resolve; });
  const waiting = stopController.start('claude', owner, 'dictation', () => gate);
  assert.equal(stopController.stopRecording('claude', owner, 'dictation'), 'pending', 'sin haber empezado a grabar no hay dictado');
  openGate(true);
  assert.equal(await waiting, false);
  stopController.dispose();
}

// ---------------------------------------------------------------------------
// Leer el dictado de la caja de la CLI (§5.3.3), con las pantallas medidas el 06-11-2026
// ---------------------------------------------------------------------------

const SPOKEN = 'Hola, esto es una prueba de dictado para ver como la caja parte las lineas cuando el texto es largo y llega hasta el final del ancho disponible, y todavia sigue un poco mas.';
const claudeBox = CLAUDE_CODE_VOICE_DICTATION;
const agyBox = ANTIGRAVITY_VOICE_DICTATION;

{
  // La caja, de la pantalla: las lineas partidas se juntan, y lo que la CLI dibuja de ayuda no es texto.
  assert.equal(boxText(claudeBox, screens.CLAUDE_TYPED), SPOKEN, 'Claude: una caja de dos lineas se lee entera');
  assert.equal(boxText(claudeBox, screens.CLAUDE_CLEARED), '');
  assert.equal(boxText(claudeBox, screens.CLAUDE_EMPTY), '');
  assert.equal(boxText(claudeBox, ['nada de una caja']), null, 'sin caja a la vista no hay lectura');
  assert.equal(boxText(agyBox, screens.AGY_TYPED), SPOKEN, 'Antigravity: lo mismo');
  assert.equal(boxText(agyBox, screens.AGY_CLEARED), '');
  for (const hint of [screens.AGY_HINT_PLAN, screens.AGY_HINT_ACCEPT_EDITS, screens.AGY_HINT_AUTO]) {
    // Medido: la ayuda de cada modo no esta atenuada (color gris fijo) y el lector sin lo atenuado la lee.
    assert.equal(boxText(agyBox, hint), '', `la ayuda de la caja vacia no es un dictado: ${hint.find((line) => line.startsWith('>'))}`);
  }
  // Ni la de un modo que la CLI nombre de otra forma: `readAntigravityQueueScreen` aparta las que conoce.
  const reworded = screens.AGY_HINT_PLAN.map((line) => (line.startsWith('>') ? '> Everything is approved (shift+tab to cycle)' : line));
  assert.equal(boxText(agyBox, reworded), '');

  // Lo que la CLI dice mientras graba o transcribe: no es texto, y hay que esperarlo.
  for (const screen of [screens.CLAUDE_LISTENING, screens.CLAUDE_PROCESSING, screens.CLAUDE_HOLDING]) {
    assert.equal(dictationBusy(claudeBox, screen), true, `Claude ocupada: ${screen.join(' | ').slice(0, 120)}`);
  }
  for (const screen of [screens.CLAUDE_TYPED, screens.CLAUDE_CLEARED, screens.CLAUDE_NO_SPEECH, screens.CLAUDE_EMPTY]) {
    assert.equal(dictationBusy(claudeBox, screen), false, `Claude libre: ${screen.join(' | ').slice(0, 120)}`);
  }
  for (const screen of [screens.AGY_CONNECTING, screens.AGY_RECORDING, screens.AGY_FINISHING]) {
    assert.equal(dictationBusy(agyBox, screen), true, `Antigravity ocupada: ${screen.join(' | ').slice(0, 120)}`);
  }
  for (const screen of [screens.AGY_TYPED, screens.AGY_CLEARED, screens.AGY_DONE_EMPTY, screens.AGY_HINT_PLAN]) {
    assert.equal(dictationBusy(agyBox, screen), false, `Antigravity libre: ${screen.join(' | ').slice(0, 120)}`);
  }
  // Una caja que solo muestra el medidor de nivel de la grabacion tambien esta ocupada.
  assert.equal(dictationBusy(claudeBox, [...screens.CLAUDE_CLEARED.slice(0, 2), '❯ ▆', ...screens.CLAUDE_CLEARED.slice(3)]), true);
  // La palabra en el hilo, por arriba de la caja, no cuenta: solo se mira la zona de la caja.
  const thread = ['● Recording 00:01 lo dijo alguien en el hilo', 'y Connecting... tambien', 'y listening… y Voice: processing…', ''];
  assert.equal(dictationBusy(agyBox, [...thread, ...screens.AGY_TYPED]), false);
  assert.equal(dictationBusy(claudeBox, [...thread, ...screens.CLAUDE_TYPED]), false);
}

/**
 * Una pty de mentira: cada pantalla se ve desde su momento, el reloj corre con las esperas, y las
 * teclas de vaciar dejan la caja como dice `clearedLines` (o no, si la CLI no las atiende).
 */
function dictationWorld(timeline, { clearedLines, clearWorks = true, clearRefused = false } = {}) {
  let clock = 0;
  let cleared = false;
  const writes = [];
  return {
    writes,
    get clock() { return clock; },
    io: {
      screen: async () => {
        if (cleared) return clearedLines;
        let current = timeline[0][1];
        for (const [at, lines] of timeline) if (at <= clock) current = lines;
        return current;
      },
      wait: async (ms) => { clock += ms; },
      now: () => clock,
      clear: async (keys) => {
        if (clearRefused) return false;
        writes.push(keys);
        if (clearWorks) cleared = true;
        return true;
      },
    },
  };
}
const CLEAR = '\x15\x0b';

{
  // Claude: graba, procesa, aparece el texto: se lee entero, se vacia la caja y el texto sale.
  const world = dictationWorld(
    [[0, screens.CLAUDE_LISTENING], [300, screens.CLAUDE_PROCESSING], [900, screens.CLAUDE_TYPED]],
    { clearedLines: screens.CLAUDE_CLEARED },
  );
  assert.deepEqual(await takeDictation(claudeBox, world.io), { kind: 'text', text: SPOKEN });
  assert.deepEqual(world.writes, [CLEAR.repeat(6)], 'dos lineas de caja: una pasada por linea, y de mas');
  assert.ok(world.clock >= 900, 'espero a que terminara de transcribir');
}
{
  // Antigravity: lo mismo, con sus indicadores.
  const world = dictationWorld(
    [[0, screens.AGY_RECORDING], [300, screens.AGY_FINISHING], [900, screens.AGY_TYPED]],
    { clearedLines: screens.AGY_CLEARED },
  );
  assert.deepEqual(await takeDictation(agyBox, world.io), { kind: 'text', text: SPOKEN });
  assert.deepEqual(world.writes, [CLEAR.repeat(6)]);
}
{
  // Sin voz, Claude lo dice ("No speech detected."): vacio enseguida y sin escribir una tecla.
  const world = dictationWorld([[0, screens.CLAUDE_LISTENING], [300, screens.CLAUDE_PROCESSING], [800, screens.CLAUDE_NO_SPEECH]]);
  assert.deepEqual(await takeDictation(claudeBox, world.io), { kind: 'empty' });
  assert.deepEqual(world.writes, []);
  assert.ok(world.clock < 800 + DICTATION_TIMING.emptyGraceMs, 'con el aviso de la CLI no se espera el plazo de gracia');
}
{
  // Sin voz, Antigravity no dice nada: vacio despues del plazo de gracia, y la ayuda de la caja no es un dictado.
  for (const last of [screens.AGY_DONE_EMPTY, screens.AGY_HINT_PLAN]) {
    const world = dictationWorld([[0, screens.AGY_RECORDING], [400, screens.AGY_FINISHING], [1200, last]]);
    assert.deepEqual(await takeDictation(agyBox, world.io), { kind: 'empty' });
    assert.deepEqual(world.writes, []);
    assert.ok(world.clock >= 1200 + DICTATION_TIMING.emptyGraceMs, 'espera el plazo de gracia antes de decir que no hubo nada');
    assert.ok(world.clock < 1200 + DICTATION_TIMING.emptyGraceMs + 500);
  }
}
{
  // El aviso de un intento anterior no gana: la CLI todavia no habia empezado a grabar.
  const world = dictationWorld(
    [[0, screens.CLAUDE_NO_SPEECH], [400, screens.CLAUDE_LISTENING], [700, screens.CLAUDE_PROCESSING], [1200, screens.CLAUDE_TYPED]],
    { clearedLines: screens.CLAUDE_CLEARED },
  );
  assert.deepEqual(await takeDictation(claudeBox, world.io), { kind: 'text', text: SPOKEN });
}
{
  // Un texto que todavia cambia no se toma: se espera a que dos lecturas seguidas digan lo mismo.
  const partial = [screens.CLAUDE_TYPED[0], screens.CLAUDE_TYPED[1], '❯ Hola, esto es', screens.CLAUDE_TYPED[4], screens.CLAUDE_TYPED[5]];
  const world = dictationWorld(
    [[0, screens.CLAUDE_PROCESSING], [500, partial], [580, screens.CLAUDE_TYPED]],
    { clearedLines: screens.CLAUDE_CLEARED },
  );
  assert.deepEqual(await takeDictation(claudeBox, world.io), { kind: 'text', text: SPOKEN });
}
{
  // La caja no se vacia (una tecla cambiada en la CLI): el texto queda donde estaba y no sale a medias.
  const world = dictationWorld([[0, screens.CLAUDE_TYPED]], { clearWorks: false });
  assert.deepEqual(await takeDictation(claudeBox, world.io), { kind: 'kept' });
  assert.equal(world.writes.length, 4, 'cuatro tandas y se rinde');
}
{
  // La escritura se niega (la terminal ya no esta): no se reintenta.
  const world = dictationWorld([[0, screens.CLAUDE_TYPED]], { clearRefused: true });
  assert.deepEqual(await takeDictation(claudeBox, world.io), { kind: 'kept' });
  assert.deepEqual(world.writes, []);
}
{
  // Nunca se cuelga: sin caja a la vista (un dialogo encima), vacio al llegar al plazo.
  const world = dictationWorld([[0, ['un dialogo tapa la caja', 'Enter para seguir']]]);
  assert.deepEqual(await takeDictation(claudeBox, world.io), { kind: 'empty' });
  assert.ok(world.clock >= DICTATION_TIMING.totalMs && world.clock < DICTATION_TIMING.totalMs + 1_000);
}
{
  // Grabando sin parar hasta el plazo: tampoco se cuelga, y no toma el medidor por texto.
  const world = dictationWorld([[0, screens.CLAUDE_LISTENING]]);
  assert.deepEqual(await takeDictation(claudeBox, world.io), { kind: 'empty' });
  assert.deepEqual(world.writes, []);
}

// ---------------------------------------------------------------------------
// La voz que se arranca con un comando (Antigravity), mirando la pantalla (23-12-2026, §5.3.3)
// ---------------------------------------------------------------------------

const ESC_KEY = '\x1b';
const F5_KEY = '\x1b[15~';
const F7_KEY = '\x1b[18~';

{
  // Lo que la app lee de las pantallas medidas: si la charla sigue, si no, o si algo la tapa.
  const { isLive } = ANTIGRAVITY_VOICE_CALL;
  for (const name of ['AGY_CALL_STARTING', 'AGY_CALL_QUIET', 'AGY_CALL_DRAFT', 'AGY_CALL_WORKING']) {
    assert.equal(isLive(calls[name]), true, name);
  }
  assert.equal(isLive(calls.AGY_BOX), false);
  assert.equal(isLive(calls.AGY_CALL_ENDED), false);
  assert.equal(isLive(calls.AGY_CALL_PERMISSION), null, 'un permiso la tapa: no se sabe, y no se supone');
  assert.equal(isLive([]), null, 'sin pantalla tampoco se sabe');
  // Silenciada sigue abierta, y en una terminal angosta la CLI corta la linea.
  const withLine = (line) => calls.AGY_CALL_QUIET.map((row) => (row.includes('Live 00:01') ? line : row));
  assert.equal(isLive(withLine('  ● Live 00:01 · muted · f6 unmute · esc hang up')), true);
  assert.equal(isLive(withLine('  ● Live 1:02:03 · listening · f6 mute · esc h…')), true);
  // Dicho en el hilo, o escrito en la caja, no es la charla.
  assert.equal(isLive(['  ● Live 00:01 · listening', ...calls.AGY_BOX]), false);
  assert.equal(isLive(calls.AGY_CALL_DRAFT.map((row) => (/^>/.test(row) ? '> ● Live 00:01 · listening' : /Live/.test(row) ? '' : row))), false);
  assert.equal(ANTIGRAVITY_VOICE_CALL.hangUpKey, F7_KEY);

  // Arrancar tambien mira la caja: con un permiso encima, el Enter de `/voice live` lo aprobaba.
  const blocker = (name) => voiceCommandBlocker(ANTIGRAVITY_VOICE_DICTATION, calls[name]);
  assert.equal(blocker('AGY_CALL_PERMISSION'), 'covered');
  assert.equal(voiceCommandBlocker(ANTIGRAVITY_VOICE_DICTATION, []), 'covered', 'sin pantalla no se escribe');
  assert.equal(blocker('AGY_CALL_DRAFT'), 'draft');
  for (const name of ['AGY_BOX', 'AGY_CALL_ENDED', 'AGY_CALL_WORKING']) assert.equal(blocker(name), null, name);
  const socket = readFileSync(new URL('../src/terminal-socket.ts', import.meta.url), 'utf8');
  assert.ok(/blocker = voiceCommandBlocker\(boxSpec, await screen\.linesWithoutFaint\(\)\);\s*if \(blocker === 'covered'\) return/.test(socket), 'terminal-socket.ts lo mira antes de escribir el comando');
  assert.ok(/followCommand: \(terminalId, voice\) => followCommandVoice\(terminalId, voice\)/.test(socket), 'y sigue la voz mirando la pantalla');
  assert.ok(/of hangingUp\) send\(socket, hangUpStatus\(terminalId, wait\)\)/.test(socket), 'una pagina que se recarga se entera de que el microfono sigue abierto');
}

/** El reloj de una CLI simulada: que pasa en ella, y cuando. Correr sin fin es quedarse mirando para siempre. */
function cliClock() {
  let clock = 0;
  const events = [];
  return {
    get clock() { return clock; },
    at(ms, run) { events.push({ at: ms, run }); events.sort((a, b) => a.at - b.at); },
    advance(ms) {
      const until = clock + ms;
      assert.ok(until < 15 * 60_000, 'la app se quedo mirando para siempre');
      while (events.length > 0 && events[0].at <= until) {
        const next = events.shift();
        clock = Math.max(clock, next.at);
        next.run();
      }
      clock = until;
    },
  };
}

/**
 * Antigravity en chico, como se midio con la 1.6.3: que hace cada tecla segun lo que tenga encima.
 *
 *  - Una grabacion recibe las teclas antes que el menu: Enter y F5 insertan, Esc descarta, lo demas se pierde.
 *  - La charla no: con un permiso abierto las teclas son del permiso. Enter lo aprueba, F7 no hace nada, y F5
 *    empieza una grabacion que no se ve.
 *  - Con la caja a la vista, F7 cuelga en cualquier estado y sin charla no hace nada; antes de que la charla
 *    arranque se pierde. Esc interrumpe al agente si trabaja.
 */
function agyCli({ callMs = 400, voiceMs = 120, hangsWithF7 = true } = {}) {
  const time = cliClock();
  const cli = {
    draft: '', menu: false, working: false, call: false, recorder: 'off', spoken: 'hola',
    approved: 0, rejected: 0, interrupted: 0, sent: [], typed: [], alive: true,
    get clock() { return time.clock; },
    get micOpen() { return cli.alive && (cli.call || cli.recorder !== 'off'); },
    at: time.at,
    advance: time.advance,
    /** Lo que escribe la app. */
    write(data) {
      if (!cli.alive) return false;
      cli.typed.push(data);
      cli.keys(data);
      return true;
    },
    /** Una tecla del usuario en la terminal, o lo que trae una tarjeta. */
    keys(data) {
      for (const key of data.match(/\x1b\[\d+~|[\s\S]/g) ?? []) cli.key(key);
    },
    key(key) {
      if (cli.recorder !== 'off') {
        if (key === '\r' || key === F5_KEY) {
          if (cli.recorder === 'recording') cli.draft += cli.spoken;
          cli.recorder = 'off';
        } else if (key === ESC_KEY) cli.recorder = 'off';
        return;
      }
      if (cli.menu) {
        if (key === '\r' || key === '1') { cli.menu = false; cli.approved += 1; }
        else if (key === ESC_KEY || key === '4') { cli.menu = false; cli.rejected += 1; cli.working = false; }
        else if (key === F5_KEY) cli.recorder = 'recording';
        return;
      }
      if (key === F7_KEY) { if (hangsWithF7) cli.call = false; }
      else if (key === F5_KEY) cli.record();
      else if (key === ESC_KEY) {
        if (cli.working) { cli.interrupted += 1; cli.working = false; }
        else if (cli.call && cli.draft === '') cli.call = false;
      } else if (key === '\x15' || key === '\x0b') cli.draft = '';
      else if (key === '\r') {
        const said = cli.draft;
        cli.draft = '';
        if (said === '/voice live') cli.at(time.clock + callMs, () => { cli.call = true; });
        else if (said === '/voice dictate') cli.record();
        else if (said === '/voice stop') cli.call = false;
        else if (said !== '') cli.sent.push(said);
      } else cli.draft += key;
    },
    record() {
      cli.at(time.clock + voiceMs, () => { cli.recorder = 'connecting'; });
      cli.at(time.clock + voiceMs + 700, () => { if (cli.recorder === 'connecting') cli.recorder = 'recording'; });
    },
    screen() {
      if (cli.menu) return calls.AGY_CALL_PERMISSION;
      const rule = calls.AGY_BOX[1];
      const foot = cli.working ? calls.AGY_CALL_WORKING.at(-1) : calls.AGY_BOX.at(-1);
      const voice = cli.call
        ? ['  ● Live 00:03 · listening · f6 mute · f7 hang up', rule]
        : cli.recorder === 'connecting'
          ? ['  Connecting... esc to cancel']
          : cli.recorder === 'recording' ? ['● Recording 00:01  enter or f5 to insert · esc to discard'] : [];
      return ['', rule, cli.draft === '' ? '>' : `> ${cli.draft}`, rule, ...voice, foot];
    },
  };
  return cli;
}

/** El controlador con quien mira la pantalla, armado como en `terminal-socket.ts`. */
function voiceDesk(cli, { voice: capability, call } = { voice: ANTIGRAVITY_NATIVE_VOICE, call: ANTIGRAVITY_VOICE_CALL }) {
  const waits = [];
  const taken = [];
  let done = null;
  const controller = new NativeVoiceController({
    capabilityOf: () => capability,
    isAlive: () => cli.alive,
    write: (_terminalId, data) => cli.write(data),
    followCommand: (terminalId, voice) => {
      const io = {
        wait: async (ms) => { cli.advance(ms); },
        now: () => cli.clock,
        // `queueMs`: la tecla espera su turno en la fila de la pestana, detras de un mensaje largo.
        write: async (keys) => { cli.advance(cli.queueMs ?? 0); return cli.write(keys); },
        alive: () => cli.alive && controller.follows(terminalId, voice),
      };
      done =
        voice.mode === 'live'
          ? followCall(call, {
              ...io, lines: async () => cli.screen(), title: () => cli.title?.() ?? '', asked: () => voice.order !== null, onWaiting: (wait) => waits.push(wait),
            })
          : (async () => {
              const dictation = { ...io, screen: async () => cli.screen(), order: () => voice.order };
              if ((await endCommandDictation(ANTIGRAVITY_VOICE_DICTATION, dictation)) !== 'stopped') return;
              taken.push(await collectCommandDictation(ANTIGRAVITY_VOICE_DICTATION, dictation));
            })();
      return done;
    },
  });
  return { controller, waits, taken, ended: () => done };
}

const page = {};
const openVoice = async (mode, options) => {
  const cli = agyCli(options);
  const desk = voiceDesk(cli);
  assert.equal(await desk.controller.start('agy', page, mode), true);
  return { cli, ...desk };
};
/** Todo lo que se escribio despues del comando que arranco la voz. */
const keysAfterStart = (cli) => cli.typed.slice(1);

{
  // Lo que pasaba: con un permiso abierto, colgar escribia `/voice stop` y Enter. El Enter aprobaba el comando, la
  // charla seguia y el boton se apagaba. Ahora no se contesta nada, la ventana lo dice, y cuelga cuando se puede.
  for (const [answer, approved] of [['4', 0], ['1', 1]]) {
    for (const leave of [(c) => c.stop('agy', page, 'live'), (c) => c.stop('agy', page, 'live', true), (c) => c.releaseSocket(page)]) {
      const { cli, controller, waits, ended } = await openVoice('live');
      let openAfter = null;
      cli.at(2_000, () => { cli.working = true; });
      cli.at(3_000, () => { cli.menu = true; });
      cli.at(4_000, () => leave(controller));
      cli.at(9_000, () => {
        assert.equal(cli.approved + cli.rejected, 0, 'nadie contesto el permiso por el usuario');
        assert.equal(cli.micOpen, true, 'control: la CLI no cuelga con el permiso abierto');
        assert.equal(controller.isActive('agy'), true, 'y la app sabe que sigue abierta');
        cli.keys(answer);
        openAfter = cli.clock;
      });
      await ended();
      assert.equal(cli.call, false, 'colgada');
      assert.ok(cli.clock - openAfter < 1_000, `cuelga apenas se contesta: ${cli.clock - openAfter} ms`);
      assert.equal(cli.approved, approved, 'el permiso lo contesto el usuario, y nadie mas');
      assert.equal(cli.interrupted, 0);
      assert.deepEqual(cli.sent, [], 'ni un mensaje al agente');
      assert.deepEqual(waits, ['prompt'], 'la ventana dice que el microfono sigue abierto, una vez');
      assert.deepEqual(keysAfterStart(cli), [F7_KEY], 'una sola tecla, y recien con la caja a la vista');
      assert.equal(controller.isActive('agy'), false);
    }
  }
}
{
  // Sin nada encima cuelga en el acto, quieta, con algo escrito o con el agente trabajando: ni manda lo escrito ni lo corta.
  for (const [draft, working] of [['', false], ['agrega una lista', false], ['', true], ['agrega una lista', true]]) {
    const { cli, controller, waits, ended } = await openVoice('live');
    cli.at(2_000, () => { cli.draft = draft; cli.working = working; });
    cli.at(3_000, () => controller.stop('agy', page, 'live'));
    await ended();
    assert.deepEqual([cli.call, cli.draft, cli.working, cli.interrupted], [false, draft, working, 0]);
    assert.deepEqual(cli.sent, []);
    assert.deepEqual(keysAfterStart(cli), [F7_KEY]);
    assert.deepEqual(waits, []);
    assert.ok(cli.clock < 3_700, `se sabe enseguida que colgo: ${cli.clock - 3_000} ms`);
  }
}
{
  // Colgar apenas se pide, antes de que la CLI dibuje la charla: ahi F7 se pierde (medido), y hay que verla para colgarla.
  for (const callMs of [90, 400, 1_500, 3_000]) {
    const { cli, controller, ended } = await openVoice('live', { callMs });
    cli.at(60, () => controller.stop('agy', page, 'live'));
    await ended();
    assert.equal(cli.call, false, `con ${callMs} ms de arranque queda colgada`);
    assert.ok(cli.clock > callMs, 'no se da por colgada antes de que arranque');
  }
  // Una que no arranco nunca (sin microfono): termina, sin quedarse mirando para siempre.
  const { cli, controller, waits, ended } = await openVoice('live', { callMs: 10 * 60_000 });
  cli.at(2_000, () => controller.stop('agy', page, 'live'));
  await ended();
  assert.ok(cli.clock >= CALL_TIMING.startGraceMs && cli.clock < CALL_TIMING.startGraceMs + 1_000);
  assert.deepEqual(waits, []);
}
{
  // Se colgo en la propia CLI, o se corto: la ventana se entera sola, y la app no escribe nada.
  const { cli, controller, ended } = await openVoice('live');
  cli.at(5_000, () => cli.keys(F7_KEY));
  await ended();
  assert.equal(controller.isActive('agy'), false);
  assert.deepEqual(keysAfterStart(cli), []);
  assert.ok(cli.clock >= 5_000 + CALL_TIMING.lostMs && cli.clock < 5_000 + CALL_TIMING.lostMs + 500);
  // Un redibujo a medias, sin la linea por un momento, no la da por cortada.
  const flicker = await openVoice('live');
  flicker.cli.at(3_000, () => { flicker.cli.call = false; });
  flicker.cli.at(3_000 + CALL_TIMING.lostMs - 200, () => { flicker.cli.call = true; });
  flicker.cli.at(60_000, () => { assert.equal(flicker.controller.isActive('agy'), true, 'sigue abierta'); flicker.controller.stop('agy', page, 'live'); });
  await flicker.ended();
  assert.equal(flicker.cli.call, false);
  assert.ok(flicker.cli.clock >= 60_000);
  // Ni un permiso largo, que la tapa.
  const covered = await openVoice('live');
  covered.cli.at(3_000, () => { covered.cli.menu = true; });
  covered.cli.at(120_000, () => { assert.equal(covered.controller.isActive('agy'), true); covered.cli.keys('4'); });
  covered.cli.at(121_000, () => covered.controller.stop('agy', page, 'live'));
  await covered.ended();
  assert.deepEqual(covered.waits, [], 'sin haber pedido colgar no hay nada que avisar');
}
{
  // La tecla no cuelga (otra tecla configurada en la CLI): se dice, se sigue probando y se entera si se cuelga ahi.
  const { cli, controller, waits, ended } = await openVoice('live', { hangsWithF7: false });
  cli.at(2_000, () => controller.stop('agy', page, 'live'));
  cli.at(5_500, () => assert.deepEqual(waits, []));
  cli.at(7_000, () => assert.deepEqual(waits, ['stuck']));
  cli.at(20_000, () => { cli.call = false; });
  await ended();
  assert.deepEqual(waits, ['stuck']);
  assert.ok(new Set(keysAfterStart(cli)).size === 1 && keysAfterStart(cli)[0] === F7_KEY, 'nunca otra tecla');
  assert.ok(keysAfterStart(cli).length <= 18_000 / CALL_TIMING.retryMs + 1, 'ni una tras otra');
}
{
  // Cerrar la pestana o apagar el servidor con un permiso abierto: ni una tecla. El proceso muere, y con el la charla.
  for (const mode of ['live', 'dictation']) {
    for (const close of [(c) => c.releaseTerminal('agy'), (c) => c.dispose()]) {
      const { cli, controller, ended } = await openVoice(mode);
      let before = [];
      cli.at(3_000, () => { cli.menu = true; });
      cli.at(4_000, () => { before = keysAfterStart(cli); close(controller); assert.equal(controller.isActive('agy'), false); });
      await ended();
      assert.deepEqual(keysAfterStart(cli), before, 'nada escrito al cerrar');
      assert.equal(cli.approved + cli.rejected, 0, 'y el permiso, sin contestar');
    }
  }
  // La CLI que se cierra sola termina la mirada.
  const { cli, ended } = await openVoice('live');
  cli.at(3_000, () => { cli.alive = false; });
  await ended();
  assert.ok(cli.clock < 3_500);
}
{
  // Mientras se cuelga no arranca otra, ni la misma ventana recibe un "ya esta andando".
  const { cli, controller, ended } = await openVoice('live');
  const tries = [];
  cli.at(3_000, () => { cli.menu = true; });
  cli.at(4_000, () => {
    controller.stop('agy', page, 'live');
    for (const mode of ['live', 'dictation']) for (const owner of [page, {}]) tries.push(controller.start('agy', owner, mode));
    // Ni otra ventana la cuelga.
    assert.equal(controller.stopRecording('agy', {}, 'live'), 'none');
    assert.equal(controller.stopRecording('agy', page, 'live'), 'following');
  });
  cli.at(6_000, () => cli.keys('4'));
  await ended();
  assert.deepEqual(await Promise.all(tries), [false, false, false, false]);
  assert.equal(cli.typed.filter((data) => data.startsWith('/voice')).length, 1);
  assert.equal(await controller.start('agy', page, 'live'), true, 'colgada, se puede empezar otra');
  controller.stop('agy', page, 'live');
  await ended();
}

{
  // El dictado, como siempre: soltar lo inserta y va al cuadro; cancelar lo descarta. El agente sigue trabajando.
  for (const working of [false, true]) {
    const { cli, controller, taken, ended } = await openVoice('dictation');
    cli.at(500, () => { cli.working = working; });
    cli.at(3_000, () => assert.equal(controller.stopRecording('agy', page, 'dictation'), 'following'));
    await ended();
    assert.deepEqual(taken, [{ kind: 'text', text: 'hola' }]);
    assert.equal(cli.draft, '', 'y sale de la caja de la CLI');
    assert.deepEqual([cli.sent, cli.interrupted, cli.micOpen], [[], 0, false]);

    const cancelled = await openVoice('dictation');
    cancelled.cli.at(500, () => { cancelled.cli.working = working; });
    cancelled.cli.at(3_000, () => cancelled.controller.stop('agy', page, 'dictation', true));
    await cancelled.ended();
    assert.deepEqual(cancelled.taken, []);
    assert.deepEqual([cancelled.cli.draft, cancelled.cli.interrupted, cancelled.cli.micOpen], ['', 0, false]);
    assert.deepEqual(keysAfterStart(cancelled.cli), [ESC_KEY]);
  }
}
{
  // Vale la primera orden: se solto el boton y la ventana se cerro en el mismo instante. Lo dictado no se tira.
  const { cli, controller, taken, ended } = await openVoice('dictation');
  cli.at(3_000, () => { controller.stop('agy', page, 'dictation'); controller.releaseSocket(page); });
  await ended();
  assert.deepEqual(taken, [{ kind: 'text', text: 'hola' }]);
}
{
  // Un permiso que aparece mientras se dicta: la grabacion seguiria detras, sin verse, y se quedaria con las teclas de
  // la respuesta. Termina ahi, con F5, que no contesta ningun permiso; se suelte el boton cuando se suelte. Lo dicho
  // hasta entonces llega al cuadro cuando el usuario contesta, tarde lo que tarde.
  for (const release of [3_100, 4_000, 90_000]) {
    const { cli, controller, taken, ended } = await openVoice('dictation');
    cli.at(2_000, () => { cli.working = true; });
    cli.at(3_000, () => { cli.menu = true; });
    cli.at(release, () => controller.stop('agy', page, 'dictation'));
    cli.at(3_500, () => assert.deepEqual([cli.micOpen, cli.menu, taken], [false, true, []], 'el microfono no queda abierto detras del permiso'));
    cli.at(60_000, () => cli.keys('1'));
    await ended();
    assert.deepEqual(taken, [{ kind: 'text', text: 'hola' }]);
    assert.deepEqual([cli.approved, cli.rejected, cli.sent], [1, 0, []], 'la primera tecla del usuario ya es para el permiso');
    assert.equal(keysAfterStart(cli)[0], F5_KEY);
  }
  // Cancelar en ese instante descarta la grabacion y tampoco contesta el permiso.
  const cancelled = await openVoice('dictation');
  cancelled.cli.at(3_000, () => { cancelled.cli.menu = true; });
  cancelled.cli.at(3_100, () => cancelled.controller.releaseSocket(page));
  await cancelled.ended();
  assert.deepEqual(keysAfterStart(cancelled.cli), [ESC_KEY]);
  assert.deepEqual([cancelled.cli.micOpen, cancelled.cli.menu, cancelled.cli.approved, cancelled.cli.rejected], [false, true, 0, 0]);
  // Un redibujo que tapa la caja un momento no corta el dictado.
  const flicker = await openVoice('dictation');
  flicker.cli.at(3_000, () => { flicker.cli.menu = true; });
  flicker.cli.at(3_150, () => { flicker.cli.menu = false; });
  flicker.cli.at(6_000, () => { assert.equal(flicker.cli.micOpen, true); flicker.controller.stop('agy', page, 'dictation'); });
  await flicker.ended();
  assert.deepEqual(flicker.taken, [{ kind: 'text', text: 'hola' }]);
}
{
  // La CLI corto la grabacion sola (llego a su tope, o se quedo sin red) y despues aparecio un permiso: soltar mandaba
  // un Enter que lo aprobaba, y cancelar un Esc que lo rechazaba. Ahora, nada.
  for (const cancel of [false, true]) {
    const { cli, controller, ended } = await openVoice('dictation');
    cli.at(3_000, () => { cli.recorder = 'off'; cli.working = true; });
    cli.at(4_000, () => { cli.menu = true; });
    cli.at(5_000, () => controller.stop('agy', page, 'dictation', cancel));
    cli.at(8_000, () => { assert.deepEqual([cli.menu, cli.micOpen], [true, false]); cli.keys('4'); });
    await ended();
    // Cancelado no hay nada que esperar, y lo que sigue pasa sin nadie mirando.
    if (cancel) cli.advance(5_000);
    assert.deepEqual([cli.approved, cli.rejected], [0, 1], 'solo la respuesta del usuario');
    assert.deepEqual(keysAfterStart(cli), []);
  }
  // Y sin permiso: lo que la CLI dejo en su caja va al cuadro. El Enter de antes se lo mandaba al agente.
  const { cli, controller, taken, ended } = await openVoice('dictation');
  cli.at(3_000, () => { cli.recorder = 'off'; cli.draft = 'hola'; });
  cli.at(4_000, () => controller.stop('agy', page, 'dictation'));
  await ended();
  assert.deepEqual([taken, cli.sent], [[{ kind: 'text', text: 'hola' }], []]);
}
{
  // Un toque: se suelta antes de que la CLI dibuje nada. Se espera a verla, o quedaria grabando sola.
  for (const cancel of [false, true]) {
    const { cli, controller, ended } = await openVoice('dictation', { voiceMs: 900 });
    cli.at(50, () => controller.stop('agy', page, 'dictation', cancel));
    await ended();
    assert.equal(cli.micOpen, false);
    assert.ok(cli.clock >= 900);
  }
  // Una que nunca empezo a grabar, con el agente trabajando: el Esc de antes lo interrumpia.
  for (const cancel of [false, true]) {
    const { cli, controller, ended } = await openVoice('dictation', { voiceMs: 10 * 60_000 });
    cli.at(500, () => { cli.working = true; });
    cli.at(1_000, () => controller.stop('agy', page, 'dictation', cancel));
    await ended();
    assert.deepEqual([cli.interrupted, cli.sent, keysAfterStart(cli)], [0, [], []]);
    assert.ok(cli.clock < 10_000);
  }
  // Tapada antes de haberla visto grabar: no se sabe si graba. Esc no aprueba nada, grabe o no, y sale recien cuando la
  // CLI ya tuvo tiempo de atender el comando: antes, se lo llevaba el permiso y la grabacion empezaba igual.
  for (const [voiceMs, release] of [[200, 1_500], [900, 150]]) {
    const { cli, controller, ended } = await openVoice('dictation', { voiceMs });
    cli.at(100, () => { cli.menu = true; });
    cli.at(release, () => controller.stop('agy', page, 'dictation'));
    cli.at(3_000, () => { assert.deepEqual([cli.micOpen, cli.menu], [false, true], `arranca a los ${voiceMs} ms`); cli.keys('4'); });
    await ended();
    assert.deepEqual(keysAfterStart(cli), [ESC_KEY]);
    assert.deepEqual([cli.approved, cli.rejected], [0, 1], 'el permiso lo contesto el usuario');
  }
}
{
  // Al azar: permisos que aparecen y se contestan, el agente que trabaja, algo escrito en la caja de la CLI, una voz
  // que se corta sola y una orden en cualquier momento. La app nunca aprueba nada, no le manda nada al agente, y el
  // microfono termina cerrado.
  let seed = 20261223;
  // mulberry32: uno de resto lineal alterna en su ultimo bit, y salia casi siempre el mismo modo.
  const random = (max) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % max;
  };
  const kinds = { live: 0, dictation: 0, covered: 0 };
  for (let round = 0; round < 400; round += 1) {
    const mode = random(2) === 0 ? 'live' : 'dictation';
    const { cli, controller, ended } = await openVoice(mode, { callMs: 50 + random(1_500), voiceMs: 50 + random(900) });
    let answered = 0;
    let mine = 0;
    const prompts = [];
    for (let at = 200 + random(2_000); at < 9_000; at += 1_500 + random(2_500)) {
      prompts.push(at);
      cli.at(at, () => { if (!cli.menu) { cli.menu = true; cli.working = true; } });
      // El usuario insiste hasta que su tecla llega al permiso: con una grabacion detras, la primera se la lleva ella.
      const answer = (when) => cli.at(when, () => {
        if (!cli.menu) return;
        const before = cli.approved + cli.rejected;
        const key = random(2) === 0 ? '1' : '4';
        cli.keys(key);
        if (cli.approved + cli.rejected > before) { answered += 1; if (key === '1') mine += 1; } else answer(when + 700);
      });
      answer(at + 300 + random(4_000));
    }
    if (random(3) === 0) cli.at(1_000 + random(5_000), () => { if (!cli.menu && cli.recorder === 'off') cli.draft = 'algo a medias'; });
    // Una voz que se corta sola. Menos en el instante en que aparece un permiso: si justo ahi se corta un dictado, la
    // pantalla no llega a decirlo y su tecla empieza otro. Es lo que queda sin cubrir (y no aprueba nada).
    const cutAt = 1_500 + random(6_000);
    if (random(4) === 0 && prompts.every((at) => Math.abs(at - cutAt) > 400)) cli.at(cutAt, () => { cli.call = false; cli.recorder = 'off'; });
    cli.at(random(8_000), () => {
      if (cli.menu) kinds.covered += 1;
      if (random(3) === 0) controller.releaseSocket(page);
      else controller.stop('agy', page, mode, random(2) === 0);
    });
    await ended();
    // Lo que quede por pasar en la CLI.
    cli.advance(20_000);
    kinds[mode] += 1;
    const where = `ronda ${round}, ${mode}`;
    assert.equal(cli.approved, mine, `${where}: solo aprueba el usuario`);
    assert.deepEqual(cli.sent, [], `${where}: nada al agente`);
    assert.equal(cli.micOpen, false, `${where}: el microfono quedo cerrado`);
    assert.equal(controller.isActive('agy'), false, where);
    assert.ok(cli.approved + cli.rejected >= answered, where);
  }
  assert.ok(kinds.live > 100 && kinds.dictation > 100 && kinds.covered > 40, `control del azar: ${JSON.stringify(kinds)}`);
}

{
  // Lo que viaja: la charla que se pidio colgar y sigue abierta, y por que. Una pagina anterior ignora un `active: true`.
  const status = { type: 'agent.voice.status', terminalId: 't', mode: 'live', active: true };
  for (const hangingUp of ['prompt', 'stuck']) {
    assert.deepEqual(parseServerMessage(JSON.stringify({ ...status, hangingUp })), { ...status, hangingUp });
  }
  assert.deepEqual(parseServerMessage(JSON.stringify({ ...status, hangingUp: 'otra' })), status, 'un motivo que no se conoce no se inventa');

  // La ventana lo guarda por pestana: al volver a ella el boton sigue diciendo la verdad.
  const none = new Map();
  const waiting = nextHangUps(none, { ...status, hangingUp: 'prompt' });
  assert.deepEqual([...waiting], [['t', 'prompt']]);
  assert.equal(nextHangUps(waiting, { ...status, hangingUp: 'prompt' }), waiting, 'sin cambios, el mismo mapa: no se vuelve a pintar');
  assert.deepEqual([...nextHangUps(waiting, { ...status, hangingUp: 'stuck' })], [['t', 'stuck']]);
  assert.deepEqual([...nextHangUps(waiting, { ...status, active: false })], []);
  assert.equal(nextHangUps(waiting, { ...status, terminalId: 'otra', active: false }), waiting);
  assert.equal(nextHangUps(waiting, { ...status, mode: 'dictation', active: false }), waiting, 'el dictado no cuelga la charla');
  assert.equal(nextHangUps(none, status), none, 'una charla que empieza no se esta colgando');

  // Y el boton: pedir colgar no lo apaga. Sigue en rojo hasta que el servidor dice que la CLI colgo.
  const idle = { phase: 'idle', mode: null };
  for (const cancel of [false, true]) assert.deepEqual(voiceAfterOrder('live', cancel), { phase: 'ending', mode: 'live' });
  assert.deepEqual(voiceAfterOrder('dictation', false), { phase: 'transcribing', mode: 'dictation' });
  assert.deepEqual(voiceAfterOrder('dictation', true), idle);
  for (const wait of ['prompt', 'stuck']) {
    // Despues de recargar la pagina, o de volver a la pestana, lo de esta ventana esta en cero.
    assert.deepEqual(shownVoice(idle, wait), { phase: 'ending', mode: 'live' }, wait);
  }
  for (const state of [idle, { phase: 'listening', mode: 'dictation' }]) assert.equal(shownVoice(state, null), state);

  const web = (name) => readFileSync(new URL(`../../web/src/${name}`, import.meta.url), 'utf8');
  const hook = web('useComposerVoice.ts');
  assert.ok(/setState\(voiceAfterOrder\(current\.mode, cancel\)\)/.test(hook) && /shownVoice\(state, hangUp\)/.test(hook), 'el boton sale de esas dos reglas');
  assert.equal(hook.match(/latest\.current\.hangUp (?:!==|===) null/g)?.length, 2, 'ni el boton ni Espacio arrancan otra voz mientras se cuelga');
  assert.ok(/voiceHangUp=\{[^}]*voiceHangUps\.get\(activeTerminalId\)/.test(web('App.tsx')), 'App.tsx le pasa al cuadro lo de su pestana');
  assert.ok(/nextHangUps\(current, message\)/.test(web('useWorkspace.ts')), 'useWorkspace.ts lo guarda de todas');
  const box = web('Composer.tsx');
  for (const key of ['hangingUp', 'hangUpPrompt', 'hangUpStuck']) assert.ok(box.includes(`composer.voice.${key}`), `Composer.tsx dice ${key}`);
}

// ---------------------------------------------------------------------------
// La charla en vivo de Codex, por el panel de su caja y el titulo de su terminal (23-12-2026, §5.3.3)
// ---------------------------------------------------------------------------

const F8_KEY = '\x1b[19~';
const codexDesk = { voice: CODEX_NATIVE_VOICE, call: CODEX_VOICE_CALL };

/** El panel como lo dibuja `voice_strip.rs` (igual de la 0.166 a la 0.180), para los anchos y los estados que no se midieron. */
function codexPanel(activity, { cols = 74, mark = '●', muted = false } = {}) {
  const width = cols - 2;
  const controls = `f9 ${muted ? 'unmute' : 'mute  '}   /voice stop`;
  const status = `voice ${mark}`;
  const full = `${status} ${activity}`;
  // Angosta suelta primero lo que esta haciendo, despues la tecla de silenciar.
  if (width > full.length + controls.length) return ` ${full}${controls.padStart(width - full.length)}`;
  if (width > status.length + controls.length) return ` ${status}${controls.padStart(width - status.length)}`;
  return ` voice${'/voice stop'.padStart(width - 5)}`;
}
const withPanel = (panel, screen = codexCalls.CODEX_CALL_CONNECTING) => screen.map((row) => (/^ voice /.test(row) ? panel : row));

{
  // Lo que la app lee de las pantallas medidas.
  const { isLive, openTitle, hangUpKey } = CODEX_VOICE_CALL;
  for (const name of ['CODEX_CALL_CONNECTING', 'CODEX_CALL_CONNECTING_110', 'CODEX_CALL_CONNECTING_45', 'CODEX_CALL_CONNECTING_LOW', 'CODEX_CALL_CONNECTED', 'CODEX_CALL_CONNECTED_45', 'CODEX_CALL_MUTED']) {
    assert.equal(isLive(codexCalls[name]), true, name);
  }
  for (const name of ['CODEX_BOX', 'CODEX_CALL_FAILED', 'CODEX_CALL_HUNG_UP', 'CODEX_CALL_CUT']) assert.equal(isLive(codexCalls[name]), false, name);
  for (const name of ['CODEX_APPROVAL', 'CODEX_APPROVAL_CALL']) assert.equal(isLive(codexCalls[name]), null, `${name}: un permiso la tapa, y no se supone`);
  assert.equal(isLive([]), null, 'sin pantalla tampoco se sabe');
  // Los demas anchos y estados, de su codigo publico. El control es que esta copia del panel dibuja lo mismo que lo medido.
  assert.equal(codexPanel('connecting', { mark: '⠙' }), codexCalls.CODEX_CALL_CONNECTING[4]);
  assert.equal(codexPanel('connecting', { mark: '⠙', cols: 45 }), codexCalls.CODEX_CALL_CONNECTING_45[4]);
  assert.equal(codexPanel('listening'), codexCalls.CODEX_CALL_CONNECTED[4]);
  assert.equal(codexPanel('listening', { cols: 45 }), codexCalls.CODEX_CALL_CONNECTED_45[4]);
  assert.equal(codexPanel('muted', { mark: '◌', muted: true }), codexCalls.CODEX_CALL_MUTED[4]);
  for (const cols of [110, 74, 45, 36, 30, 22]) {
    for (const [activity, options] of [['listening', {}], ['speaking', {}], ['heard', {}], ['muted', { mark: '◌', muted: true }]]) {
      assert.equal(isLive(withPanel(codexPanel(activity, { ...options, cols }))), true, `${activity} con ${cols} columnas`);
    }
  }
  // Sin animaciones no dibuja los medidores; con algo escrito o adjunto la caja crece, y el panel sigue encima.
  assert.equal(isLive(codexCalls.CODEX_CALL_CONNECTING.filter((row) => !/^ +mic /.test(row))), true);
  assert.equal(isLive(codexCalls.CODEX_CALL_CONNECTING.flatMap((row) => (/^›/.test(row) ? ['› agrega una lista', '  › con una cita'] : [row]))), true);
  // Dicho en el hilo, o escrito en la caja, no es la charla.
  assert.equal(isLive([codexCalls.CODEX_CALL_CONNECTING[4], '', '• Asi se ve el panel de voz.', '', '', '', '', ...codexCalls.CODEX_BOX]), false);
  assert.equal(isLive(codexCalls.CODEX_BOX.map((row) => (/^›/.test(row) ? '› voice ● listening   /voice stop' : row))), false);
  assert.equal(isLive(codexCalls.CODEX_BOX.map((row) => (/^›/.test(row) ? '› 1. comprar pan' : row))), false, 'una lista escrita en la caja no es un menu');
  // Un menu que no se reconoce tampoco es la caja: su opcion elegida tambien empieza con `›`.
  assert.equal(isLive(['  Pick one', '', '› 1. This one', '  2. That one']), null);
  // Con cualquiera de los menus medidos no se sabe, tampoco con los que dejan la caja a la vista debajo.
  for (const [name, { lines }] of Object.entries(CODEX_MENU_SCREENS)) assert.equal(isLive(lines), null, name);
  // La caja con su pie partido, el del usuario o tapado (§10.27): sin panel no hay charla, y con el si.
  for (const [group, screens] of Object.entries(CODEX_FOOTER_SCREENS)) {
    for (const [name, { lines }] of Object.entries(screens)) assert.equal(isLive(lines), false, `${group}.${name}`);
  }
  // Un dialogo centrado puede tapar el panel y deja la caja a la vista: tampoco se sabe.
  for (const [group, screens] of Object.entries(CODEX_DIALOG_SCREENS)) {
    if (group === 'inline74') continue;
    for (const [name, { lines }] of Object.entries(screens)) assert.equal(isLive(lines), null, `${group}.${name}`);
  }
  const { typed: longFolder } = CODEX_FOOTER_SCREENS.long45;
  const box = longFolder.lines.findLastIndex((row) => /^›/.test(row));
  assert.ok(!longFolder.lines.some((row) => /\s·\s(?:[A-Za-z]:|~)/.test(row)), 'control: la carpeta no entra en la fila del modelo');
  assert.equal(isLive(longFolder.lines.with(box, '› 1. comprar pan')), false, 'una lista escrita, con el pie partido en varias filas');
  assert.equal(isLive(longFolder.lines.toSpliced(box, 0, codexPanel('listening', { cols: 45 }), '')), true);
  assert.equal(isLive(['  Pick one', '', '› 1. This one', '  2. That one', '', '  some keys · other keys']), null, 'un menu con atajos que no se conocen');

  // El titulo: `●` mientras el microfono escucha, tambien con un permiso encima. Sin el no dice nada.
  for (const name of ['CODEX_TITLE_CALL', 'CODEX_TITLE_APPROVAL_CALL']) assert.ok(openTitle.test(codexCalls[name]), name);
  for (const name of ['CODEX_TITLE', 'CODEX_TITLE_APPROVAL']) assert.ok(!openTitle.test(codexCalls[name]), name);
  assert.ok(openTitle.test('● ⠹ aw-espacios') && openTitle.test('●'), 'trabajando, o sin nada mas en el titulo');
  assert.ok(!openTitle.test('Un hilo ● con un punto') && !openTitle.test(''));
  assert.equal(hangUpKey, F8_KEY);
  assert.equal(createCodexAdapter().nativeVoiceCall, CODEX_VOICE_CALL, 'el adaptador la declara');

  // Las dos senales juntas, que es lo que se mira antes de arrancar y mientras dura.
  assert.equal(callIsLive(CODEX_VOICE_CALL, codexCalls.CODEX_APPROVAL_CALL, codexCalls.CODEX_TITLE_APPROVAL_CALL), true);
  assert.equal(callIsLive(CODEX_VOICE_CALL, codexCalls.CODEX_APPROVAL, codexCalls.CODEX_TITLE_APPROVAL), null);
  assert.equal(callIsLive(CODEX_VOICE_CALL, codexCalls.CODEX_CALL_CONNECTING, codexCalls.CODEX_TITLE), true, 'conectando, antes de que el microfono se abra');
  assert.equal(callIsLive(CODEX_VOICE_CALL, codexCalls.CODEX_BOX, codexCalls.CODEX_TITLE), false);
  assert.equal(callIsLive(ANTIGRAVITY_VOICE_CALL, calls.AGY_BOX, '● lo que sea'), false, 'una CLI sin esa senal no mira el titulo');
}
{
  // El titulo sale del emulador de verdad, hasta donde llego la ultima lectura, y no se pierde entre dibujo y dibujo.
  const screen = createPtyScreen(74, 8, '\x1b]0;aw-espacios\x07');
  assert.equal(screen.title(), '', 'sin haber leido nada todavia');
  await screen.lines();
  assert.equal(screen.title(), 'aw-espacios', 'el que ya estaba en lo guardado de la pestana');
  screen.feed('\x1b]2;● aw-esp');
  await screen.lines();
  assert.equal(screen.title(), 'aw-espacios', 'uno partido en dos trozos no se lee a medias');
  screen.feed('acios\x1b\\ un texto cualquiera');
  await screen.lines();
  assert.equal(screen.title(), '● aw-espacios');
  screen.dispose();
}

/**
 * Codex en chico: lo medido con la 0.172, tambien con la charla conectada.
 *
 *  - F8 la abre si no hay ninguna, y la cuelga si conecta o esta abierta. Mientras termina de cerrar no hace nada. **Con
 *    la anterior ya cortada abre otra.** Con un permiso abierto hace lo mismo, sin contestarlo.
 *  - El microfono se abre a los 0,1 s. El titulo lleva `●` mientras escucha; `titled: false` es el usuario que lo quito.
 *  - Recien abierta la CLI, F8 se pierde (`deafMs`).
 *  - En una PC lenta la pantalla sigue mostrando la charla un rato despues de colgarla (`repaintMs`; medido: 0,03 s).
 */
function codexCli({ connectMs = 800, closeMs = 300, fails = false, titled = true, deafMs = 0, queueMs = 0, repaintMs = 0 } = {}) {
  const time = cliClock();
  let attempt = 0;
  let staleUntil = 0;
  const hangingUp = () => { staleUntil = time.clock + repaintMs; };
  const cli = {
    call: 'off', listening: false, muted: false, menu: false, working: false, draft: '', alive: true, titled, fails, queueMs,
    opened: 0, stillStopping: 0, approved: 0, rejected: 0, interrupted: 0, sent: [], typed: [],
    get clock() { return time.clock; },
    get micOpen() { return cli.alive && cli.listening; },
    at: time.at,
    advance: time.advance,
    write(data) {
      if (!cli.alive) return false;
      cli.typed.push(data);
      cli.keys(data);
      return true;
    },
    keys(data) {
      for (const key of data.match(/\x1b\[\d+~|[\s\S]/g) ?? []) cli.key(key);
    },
    /** La charla termina, sea por lo que sea. */
    drop() { attempt += 1; cli.call = 'off'; cli.listening = false; cli.muted = false; },
    f8() {
      if (cli.clock < deafMs) return;
      if (cli.call === 'closing') { cli.stillStopping += 1; return; }
      if (cli.call === 'connecting') { hangingUp(); cli.drop(); return; }
      attempt += 1;
      const mine = attempt;
      const later = (ms, run) => cli.at(cli.clock + ms, () => { if (attempt === mine) run(); });
      if (cli.call === 'open') { hangingUp(); cli.call = 'closing'; cli.listening = false; later(closeMs, () => cli.drop()); return; }
      cli.opened += 1;
      cli.call = 'connecting';
      later(100, () => { cli.listening = true; });
      later(connectMs, () => { if (cli.fails) cli.drop(); else cli.call = 'open'; });
    },
    key(key) {
      if (key === F8_KEY) { cli.f8(); return; }
      if (cli.menu) {
        if (key === '\r' || key === '1' || key === 'y') { cli.menu = false; cli.approved += 1; }
        else if (key === ESC_KEY || key === '3') { cli.menu = false; cli.rejected += 1; cli.working = false; }
        return;
      }
      if (key === ESC_KEY) { if (cli.working) { cli.interrupted += 1; cli.working = false; } }
      else if (key === '\r') { if (cli.draft !== '') cli.sent.push(cli.draft); cli.draft = ''; }
      else cli.draft += key;
    },
    /** F9. Con un permiso abierto no hace nada: solo vale con la caja a la vista. */
    mute() { if (cli.menu || cli.call !== 'open') return; cli.muted = !cli.muted; cli.listening = !cli.muted; },
    screen() {
      if (cli.menu) return codexCalls.CODEX_APPROVAL_CALL;
      const shown = cli.call === 'connecting' || cli.call === 'open' || cli.clock < staleUntil;
      const panel = codexPanel(cli.call === 'connecting' ? 'connecting' : cli.muted ? 'muted' : 'listening', { mark: cli.muted ? '◌' : '●', muted: cli.muted });
      const rows = shown ? withPanel(panel) : codexCalls.CODEX_BOX;
      return rows.map((row) => (/^›/.test(row) && cli.draft !== '' ? `› ${cli.draft}` : row));
    },
    title() {
      const base = cli.menu ? codexCalls.CODEX_TITLE_APPROVAL : codexCalls.CODEX_TITLE;
      return cli.titled && (cli.listening || cli.clock < staleUntil) ? `● ${base}` : base;
    },
  };
  return cli;
}
const openCodex = async (options) => {
  const cli = codexCli(options);
  const desk = voiceDesk(cli, codexDesk);
  // Como `terminal-socket.ts`: antes de escribir F8 se mira si ya hay una charla abierta.
  const start = () => desk.controller.start('codex', page, 'live', async () => (callIsLive(CODEX_VOICE_CALL, cli.screen(), cli.title()) === true ? 'running' : true));
  assert.equal(await start(), true);
  return { cli, start, ...desk };
};
{
  // Controles de la CLI simulada: hace lo que se midio, y sus titulos son los medidos.
  const cli = codexCli();
  cli.keys(F8_KEY); cli.advance(150);
  assert.deepEqual([cli.call, cli.title()], ['connecting', codexCalls.CODEX_TITLE_CALL]);
  cli.menu = true;
  assert.equal(cli.title(), codexCalls.CODEX_TITLE_APPROVAL_CALL);
  cli.keys(F8_KEY);
  assert.deepEqual([cli.call, cli.menu, cli.title()], ['off', true, codexCalls.CODEX_TITLE_APPROVAL], 'cuelga con el permiso abierto, y no lo contesta');
  cli.keys(F8_KEY); cli.advance(2_000); cli.drop(); cli.keys(F8_KEY);
  assert.deepEqual([cli.opened, cli.call], [3, 'connecting'], 'con la anterior ya cortada, F8 abre otra');
}
{
  // Lo que pasaba: la charla se cortaba sola (esta cuenta no llega a conectar: 1 a 3 s) y el boton seguia en rojo. El clic
  // para apagarlo era un F8 que abria otra, con el microfono abierto y el boton apagado. Ahora la app se entera sola.
  for (const connectMs of [800, 2_500]) {
    const { cli, controller, start, waits, ended } = await openCodex({ connectMs, fails: true });
    await ended();
    assert.deepEqual([cli.micOpen, controller.isActive('codex')], [false, false]);
    assert.deepEqual(cli.typed, [F8_KEY], 'el que la abrio, y nada mas');
    assert.ok(cli.clock >= connectMs + CALL_TIMING.lostMs && cli.clock < connectMs + CALL_TIMING.lostMs + 500, `${cli.clock} ms`);
    assert.deepEqual(waits, []);
    // El clic siguiente es para hablar, y abre una.
    cli.fails = false;
    assert.equal(await start(), true);
    assert.equal(cli.opened, 2);
    cli.at(cli.clock + 3_000, () => controller.stop('codex', page, 'live'));
    await ended();
    assert.deepEqual([cli.micOpen, cli.opened], [false, 2]);
  }
  // El clic que llega justo cuando se corto, con el boton todavia en rojo: nada que colgar, y no se escribe nada.
  for (const late of [20, 90, 400, 1_300]) {
    const { cli, controller, ended } = await openCodex({ fails: true });
    cli.at(800 + late, () => controller.stop('codex', page, 'live'));
    await ended();
    assert.deepEqual([cli.typed, cli.opened, cli.micOpen], [[F8_KEY], 1, false], `${late} ms despues`);
    assert.ok(cli.clock < 800 + late + 600, 'y el boton se apaga enseguida');
  }
}
{
  // Colgar una abierta: un F8, y se sabe enseguida. Ni manda lo escrito, ni corta al agente.
  for (const [at, draft, working] of [[150, '', false], [3_000, '', false], [3_000, 'agrega una lista', false], [3_000, '', true]]) {
    const { cli, controller, waits, ended } = await openCodex();
    cli.at(at - 50, () => { cli.draft = draft; cli.working = working; });
    cli.at(at, () => controller.stop('codex', page, 'live'));
    await ended();
    assert.deepEqual([cli.micOpen, cli.draft, cli.working, cli.interrupted, cli.sent], [false, draft, working, 0, []]);
    assert.deepEqual([cli.typed, cli.opened], [[F8_KEY, F8_KEY], 1]);
    assert.deepEqual(waits, []);
    assert.ok(cli.clock < at + 700, `se sabe enseguida que colgo: ${cli.clock - at} ms`);
  }
  // Silenciada tambien esta abierta: el titulo ya no lo dice, el panel si.
  const { cli, controller, ended } = await openCodex();
  cli.at(2_000, () => cli.mute());
  cli.at(60_000, () => { assert.equal(controller.isActive('codex'), true, 'silenciada no es colgada'); controller.stop('codex', page, 'live'); });
  await ended();
  assert.deepEqual([cli.call, cli.opened, cli.typed.length], ['off', 1, 2]);
}
{
  // Con un permiso abierto, que es cuando mas se quiere cortar: cuelga en el acto, porque el titulo dice que el microfono
  // sigue escuchando y despues que ya no. El permiso queda como estaba.
  for (const leave of [(c) => c.stop('codex', page, 'live'), (c) => c.releaseSocket(page)]) {
    const { cli, controller, waits, ended } = await openCodex();
    cli.at(2_000, () => { cli.working = true; cli.menu = true; });
    cli.at(5_000, () => leave(controller));
    await ended();
    assert.deepEqual([cli.micOpen, cli.menu, cli.approved, cli.rejected, cli.opened], [false, true, 0, 0, 1]);
    assert.deepEqual([cli.typed.length, waits], [2, []]);
    assert.ok(cli.clock < 5_700, `sin esperar la respuesta: ${cli.clock - 5_000} ms`);
  }
  // Se corto sola detras del permiso: se sabe por el titulo, y el clic no abre otra.
  for (const asked of [null, 20, 1_000]) {
    const { cli, controller, waits, ended } = await openCodex();
    cli.at(2_000, () => { cli.menu = true; });
    cli.at(5_000, () => cli.drop());
    if (asked !== null) cli.at(5_000 + asked, () => controller.stop('codex', page, 'live'));
    await ended();
    assert.deepEqual([cli.typed, cli.opened, cli.micOpen, cli.menu, waits], [[F8_KEY], 1, false, true, []]);
    assert.ok(cli.clock < 5_000 + CALL_TIMING.lostMs + 500);
  }
  // Pedida con el permiso ya abierto: se la oye por el titulo aunque la pantalla no la muestre nunca.
  const hidden = codexCli();
  hidden.menu = true;
  const desk = voiceDesk(hidden, codexDesk);
  assert.equal(await desk.controller.start('codex', page, 'live'), true);
  hidden.at(20_000, () => { assert.equal(desk.controller.isActive('codex'), true); desk.controller.stop('codex', page, 'live'); });
  await desk.ended();
  assert.deepEqual([hidden.micOpen, hidden.opened, hidden.approved + hidden.rejected, hidden.menu], [false, 1, 0, true]);
}
{
  // Cuando el titulo no lo dice (silenciada, o el usuario lo quito de su titulo) y un permiso la tapa, no se sabe si
  // sigue: ni una tecla, porque F8 podria abrir otra. Se avisa, y cuelga apenas se ve la caja.
  for (const setup of [{ titled: false }, { muted: true }]) {
    const { cli, controller, waits, ended } = await openCodex({ titled: setup.titled ?? true });
    if (setup.muted === true) cli.at(1_500, () => cli.mute());
    cli.at(2_000, () => { cli.menu = true; });
    cli.at(5_000, () => controller.stop('codex', page, 'live'));
    cli.at(9_000, () => {
      assert.deepEqual([cli.typed, waits], [[F8_KEY], ['prompt']]);
      cli.keys('3');
    });
    await ended();
    assert.deepEqual([cli.call, cli.approved, cli.rejected, cli.opened], ['off', 0, 1, 1]);
    assert.ok(cli.clock < 10_000);
    // Y si se corto sola ahi detras, tampoco se abre otra al destaparse.
    const dropped = await openCodex({ titled: false });
    dropped.cli.at(2_000, () => { dropped.cli.menu = true; });
    dropped.cli.at(4_000, () => dropped.cli.drop());
    dropped.cli.at(5_000, () => dropped.controller.stop('codex', page, 'live'));
    dropped.cli.at(9_000, () => dropped.cli.keys('3'));
    await dropped.ended();
    assert.deepEqual([dropped.cli.typed, dropped.cli.opened, dropped.cli.micOpen], [[F8_KEY], 1, false]);
  }
}
{
  // Una que ya estaba abierta en la CLI (el usuario apreto F8 ahi): el boton la toma como esta, y otro clic la cuelga.
  for (const menu of [false, true]) {
    const cli = codexCli();
    cli.keys(F8_KEY);
    cli.advance(3_000);
    cli.menu = menu;
    const desk = voiceDesk(cli, codexDesk);
    const running = async () => (callIsLive(CODEX_VOICE_CALL, cli.screen(), cli.title()) === true ? 'running' : true);
    assert.equal(await desk.controller.start('codex', page, 'live', running), true);
    assert.deepEqual([cli.typed, cli.micOpen], [[], true], 'arrancar no la cuelga');
    cli.at(8_000, () => { assert.equal(desk.controller.isActive('codex'), true); desk.controller.stop('codex', page, 'live'); });
    await desk.ended();
    assert.deepEqual([cli.typed, cli.micOpen, cli.opened], [[F8_KEY], false, 1]);
  }
}
{
  // F8 que se pierde (la CLI recien abierta): no arranco ninguna. El boton no queda en rojo para siempre, y no se insiste.
  const { cli, controller, ended } = await openCodex({ deafMs: 1_000 });
  await ended();
  assert.deepEqual([cli.typed, cli.opened, controller.isActive('codex')], [[F8_KEY], 0, false]);
  assert.ok(cli.clock >= CALL_TIMING.unseenMs && cli.clock < CALL_TIMING.unseenMs + 2_000, `${cli.clock} ms`);
  // Y con Antigravity lo mismo: una charla que no se llega a ver.
  const never = await openVoice('live', { callMs: 10 * 60_000 });
  await never.ended();
  assert.ok(never.cli.clock >= CALL_TIMING.unseenMs && never.cli.clock < CALL_TIMING.unseenMs + 2_000);
  assert.deepEqual(keysAfterStart(never.cli), []);
  // Mientras algo la tapa no cuenta: puede estar abierta atras.
  const covered = await openCodex({ titled: false });
  covered.cli.at(20, () => { covered.cli.menu = true; });
  covered.cli.at(60_000, () => { assert.equal(covered.controller.isActive('codex'), true); covered.cli.keys('3'); });
  covered.cli.at(61_000, () => covered.controller.stop('codex', page, 'live'));
  await covered.ended();
  assert.deepEqual([covered.cli.micOpen, covered.cli.opened], [false, 1]);
}
{
  // La tecla que espera su turno detras de un mensaje largo: el segundo F8 no sale pegado al primero, que abriria otra.
  for (const queueMs of [1_000, 5_000]) {
    const { cli, controller, ended } = await openCodex();
    cli.at(3_000, () => { cli.queueMs = queueMs; controller.stop('codex', page, 'live'); });
    await ended();
    assert.deepEqual([cli.opened, cli.micOpen, cli.typed], [1, false, [F8_KEY, F8_KEY]], `con ${queueMs} ms de fila`);
    assert.ok(cli.clock > 3_000 + queueMs, 'control: la tecla espero su turno');
  }
  // Y en una PC lenta, donde la pantalla la muestra todavia abierta despues de colgarla: insistir antes de tiempo abre otra.
  for (const [repaintMs, queueMs] of [[500, 0], [1_500, 0], [500, 2_500], [1_500, 5_000]]) {
    const { cli, controller, ended } = await openCodex({ repaintMs, closeMs: 100 });
    cli.at(3_000, () => { cli.queueMs = queueMs; controller.stop('codex', page, 'live'); });
    await ended();
    cli.advance(5_000);
    assert.deepEqual([cli.opened, cli.micOpen, cli.typed], [1, false, [F8_KEY, F8_KEY]], `redibuja a los ${repaintMs} ms, con ${queueMs} ms de fila`);
  }
}
{
  // Al azar: permisos, silencios, cortes solos, el usuario que la cuelga o la abre en la CLI, y una orden en cualquier
  // momento. La app nunca abre una charla de mas, no contesta permisos, y despues de colgar no queda microfono abierto.
  let seed = 20261224;
  const random = (max) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % max;
  };
  const kinds = { covered: 0, dropped: 0, muted: 0, untitled: 0, byHand: 0 };
  for (let round = 0; round < 400; round += 1) {
    const { cli, controller, ended } = await openCodex({
      connectMs: 300 + random(2_500), closeMs: 50 + random(900), fails: random(6) === 0, titled: random(4) !== 0,
    });
    if (!cli.titled) kinds.untitled += 1;
    let byHand = 0;
    let mine = 0;
    const prompts = [];
    for (let at = 200 + random(3_000); at < 9_000; at += 1_500 + random(3_000)) {
      prompts.push(at);
      cli.at(at, () => { cli.menu = true; cli.working = true; });
      const key = random(2) === 0 ? '1' : '3';
      cli.at(at + 300 + random(3_500), () => { if (cli.menu) { cli.keys(key); if (key === '1') mine += 1; } });
    }
    const orderAt = random(8_000);
    // Menos en el instante en que aparece un permiso: entre dos miradas no se llega a ver que se silencio, y sin titulo
    // pasa por cortada. Es lo que queda sin cubrir, y ahi el microfono no escucha.
    const muteAt = 1_000 + random(6_000);
    if (random(4) !== 0 && prompts.every((at) => at < muteAt || at - muteAt > 300)) {
      cli.at(muteAt, () => { cli.mute(); if (cli.muted) kinds.muted += 1; });
    }
    if (random(3) === 0) cli.at(1_000 + random(7_000), () => { if (cli.call !== 'off') { kinds.dropped += 1; cli.drop(); } });
    // El usuario aprieta F8 en la terminal, un rato antes de la orden.
    if (random(5) === 0 && orderAt > 3_000) cli.at(1_000 + random(orderAt - 2_900), () => { kinds.byHand += 1; const before = cli.opened; cli.f8(); byHand += cli.opened - before; });
    cli.at(orderAt, () => {
      if (cli.menu) kinds.covered += 1;
      if (random(3) === 0) controller.releaseSocket(page);
      else controller.stop('codex', page, 'live', random(2) === 0);
    });
    await ended();
    const over = cli.clock;
    const where = `ronda ${round}, a los ${over} ms`;
    assert.equal(cli.opened, 1 + byHand, `${where}: la app no abrio ninguna de mas`);
    assert.equal(controller.isActive('codex'), false, where);
    if (over >= orderAt) assert.equal(cli.call === 'connecting' || cli.call === 'open', false, `${where}: colgada`);
    cli.advance(20_000);
    assert.equal(cli.approved, mine, `${where}: solo aprueba el usuario`);
    assert.deepEqual([cli.sent, cli.interrupted, cli.opened], [[], 0, 1 + byHand], where);
  }
  assert.ok(Object.values(kinds).every((count) => count > 25), `control del azar: ${JSON.stringify(kinds)}`);
}
{
  // El cableado: el socket mira si ya hay una antes de escribir, y le pasa el titulo a quien la sigue.
  const socket = readFileSync(new URL('../src/terminal-socket.ts', import.meta.url), 'utf8');
  assert.ok(/if \(mode === 'live' && \(await liveCallOpen\(terminalId\)\)\) return 'running';/.test(socket));
  assert.ok(/return callIsLive\(call, await screen\.lines\(\), screen\.title\(\)\) === true;/.test(socket), 'tapada y sin saberlo no es abierta');
  assert.ok(/lines: \(\) => screen\.lines\(\),\s*title: \(\) => screen\.title\(\),/.test(socket));
  // La pantalla de una pestana reenvia cada lectura a mano: sin esta linea el titulo no llegaria nunca.
  assert.ok(/title: \(\) => screen\.title\(\),/.test(readFileSync(new URL('../src/terminal-registry.ts', import.meta.url), 'utf8')));
}
{
  // Una charla que se corta sola apagaba el boton sin decir nada. Lo dice la ventana que la tenia, y solo ella.
  const mine = { mode: 'live', started: true };
  assert.equal(endNotice(mine, 'live'), 'ended');
  assert.equal(endNotice(null, 'live'), null, 'la que pidio colgarla, u otra ventana');
  assert.equal(endNotice({ mode: 'live', started: false }, 'live'), null, 'la que no arranco ya dice por que');
  assert.equal(endNotice({ mode: 'dictation', started: true }, 'dictation'), null, 'el dictado tiene sus avisos');
  assert.equal(endNotice({ mode: 'dictation', started: true }, 'live'), null);
  assert.ok(voiceNoticeMs('ended') >= 10_000, 'manda a mirar otra pestana: hay que llegar a leerlo');
  const web = (name) => readFileSync(new URL(`../../web/src/${name}`, import.meta.url), 'utf8');
  const hook = web('useComposerVoice.ts');
  assert.ok(/current\.started = true;/.test(hook) && /endNotice\(current, message\.mode\)/.test(hook) && /if \(told !== null\) setNotice\(told\);/.test(hook));
  assert.ok(/voice\.notice === 'ended'\s*\? t\('composer\.voice\.ended'\)/.test(web('Composer.tsx')));
  assert.ok(/voice\.notice === 'ended' \? 'handoff-notice' : 'composer-problem'/.test(web('Composer.tsx')), 'no es un fallo');
}

// ---------------------------------------------------------------------------
// El cuadro: donde cae lo dictado, y el gesto de mantener Espacio (web/src/composer-voice.ts)
// ---------------------------------------------------------------------------

{
  assert.equal(dictationInsertion('', 0, 0, 'hola'), 'hola');
  assert.equal(dictationInsertion('hola', 4, 4, 'mundo'), ' mundo', 'detras de una palabra, con un espacio');
  assert.equal(dictationInsertion('hola ', 5, 5, 'mundo'), 'mundo', 'sin duplicar el espacio');
  assert.equal(dictationInsertion('hola\n', 5, 5, 'mundo'), 'mundo', 'despues de un salto de linea');
  assert.equal(dictationInsertion('abcd', 2, 2, 'x'), ' x ', 'en medio de una palabra: separado de los dos lados');
  assert.equal(dictationInsertion('ab cd', 2, 2, 'x'), ' x', 'antes de un espacio ya hay separacion');
  assert.equal(dictationInsertion('uno dos', 0, 0, 'cero'), 'cero ', 'al principio de un texto');
  assert.equal(dictationInsertion('hola XX', 5, 7, 'mundo'), 'mundo', 'lo seleccionado se reemplaza');

  assert.deepEqual(typedSpaceRange({ value: 'hola', start: 4 }, 'hola ', 5), { from: 4, to: 5 });
  assert.deepEqual(typedSpaceRange({ value: 'ab', start: 1 }, 'a b', 2), { from: 1, to: 2 });
  assert.equal(typedSpaceRange({ value: 'hola', start: 4 }, 'hola', 4), null, 'el espacio no llego a escribirse');
  assert.equal(typedSpaceRange({ value: 'hola', start: 4 }, 'hola x', 6), null, 'el texto cambio por otro lado');
  assert.equal(typedSpaceRange({ value: 'hola', start: 4 }, 'hola ', 4), null, 'el cursor se movio');
}

{
  const key = (extra = {}) => ({ key: ' ', repeat: false, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, isComposing: false, ...extra });
  const world = (canStart = true) => {
    const log = [];
    let scheduled = null;
    const gesture = new SpaceHoldGesture({
      canStart: () => canStart,
      onHold: (snapshot) => log.push(['hold', snapshot]),
      onRelease: () => log.push(['release']),
      schedule: (callback, ms) => { scheduled = { callback, ms }; return scheduled; },
      unschedule: (handle) => { if (scheduled === handle) scheduled = null; },
    });
    return {
      gesture,
      log,
      get scheduled() { return scheduled; },
      fire: () => { const pending = scheduled; scheduled = null; pending?.callback(); },
    };
  };
  const box = { value: 'hola', start: 4, end: 4 };
  assert.equal(HOLD_TO_TALK_MS, 1_000);

  // Un toque normal: el espacio se escribe, no se arma nada que quede colgado.
  let w = world();
  assert.equal(w.gesture.keyDown(key(), box), false, 'el primer espacio se escribe como siempre');
  assert.equal(w.scheduled?.ms, HOLD_TO_TALK_MS);
  w.gesture.keyUp({ key: ' ' });
  assert.equal(w.scheduled, null, 'soltar antes de tiempo desarma el gesto');
  assert.deepEqual(w.log, []);

  // Mantenido: las repeticiones no escriben espacios, pasado el tiempo arranca, y soltar termina.
  w = world();
  assert.equal(w.gesture.keyDown(key(), box), false);
  assert.equal(w.gesture.keyDown(key({ repeat: true }), box), true, 'la repeticion se traga');
  assert.equal(w.gesture.keyDown(key({ repeat: true }), box), true);
  assert.deepEqual(w.log, [], 'todavia no arranco');
  w.fire();
  assert.deepEqual(w.log, [['hold', { value: 'hola', start: 4 }]], 'arranca una vez, con el cuadro de antes del primer espacio');
  assert.equal(w.gesture.holding, true);
  assert.equal(w.gesture.keyDown(key({ repeat: true }), box), true, 'sigue tragando las repeticiones');
  w.gesture.keyUp({ key: ' ' });
  assert.deepEqual(w.log, [['hold', { value: 'hola', start: 4 }], ['release']]);
  assert.equal(w.gesture.holding, false);
  assert.equal(w.gesture.keyDown(key({ repeat: true }), box), false, 'sin gesto, las repeticiones pasan');

  // Soltado despues de las repeticiones pero antes del tiempo: no arranca ni suelta nada.
  w = world();
  w.gesture.keyDown(key(), box);
  assert.equal(w.gesture.keyDown(key({ repeat: true }), box), true);
  w.gesture.keyUp({ key: ' ' });
  assert.deepEqual(w.log, []);
  assert.equal(w.scheduled, null);

  // Sin voz disponible, el espacio es solo un espacio: ni se arma ni se traga nada.
  w = world(false);
  assert.equal(w.gesture.keyDown(key(), box), false);
  assert.equal(w.scheduled, null);
  assert.equal(w.gesture.keyDown(key({ repeat: true }), box), false);

  // Con modificadores, con el IME, con una seleccion o con otra tecla: nada.
  for (const extra of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { isComposing: true }, { key: 'a' }]) {
    w = world();
    assert.equal(w.gesture.keyDown(key(extra), box), false);
    assert.equal(w.scheduled, null, `no arma con ${JSON.stringify(extra)}`);
  }
  w = world();
  assert.equal(w.gesture.keyDown(key(), { value: 'hola', start: 0, end: 4 }), false);
  assert.equal(w.scheduled, null, 'con texto seleccionado el espacio lo reemplaza: no se arma');

  // Cancelar (se perdio el foco, o la voz termino por otro lado) deja todo como al principio.
  w = world();
  w.gesture.keyDown(key(), box);
  w.fire();
  w.gesture.cancel();
  w.gesture.keyUp({ key: ' ' });
  assert.deepEqual(w.log, [['hold', { value: 'hola', start: 4 }]], 'cancelado: soltar ya no suelta nada');
  assert.equal(w.gesture.holding, false);

  // Un segundo toque sin haber soltado el primero (se perdio el keyup) vuelve a armar con lo de ahora.
  w = world();
  w.gesture.keyDown(key(), box);
  w.gesture.keyDown(key(), { value: 'hola ', start: 5, end: 5 });
  w.fire();
  assert.deepEqual(w.log, [['hold', { value: 'hola ', start: 5 }]]);

  // Y despues de soltar se puede volver a mantener.
  w.gesture.keyUp({ key: ' ' });
  w.gesture.keyDown(key(), box);
  w.fire();
  assert.equal(w.log.filter((entry) => entry[0] === 'hold').length, 2);
}

{
  // Enviar solo aparece con algo para enviar; Detener, con el agente trabajando.
  const buttons = (alive, activity, hasSomething) => composerButtons({ alive, activity, hasSomething });
  assert.deepEqual(buttons(true, 'idle', false), { showStop: false, showSend: false }, 'cuadro vacio y agente quieto: ni Enviar apagado');
  assert.deepEqual(buttons(true, 'idle', true), { showStop: false, showSend: true });
  assert.deepEqual(buttons(true, 'busy', false), { showStop: true, showSend: false });
  assert.deepEqual(buttons(true, 'busy', true), { showStop: true, showSend: true }, 'mandar mientras trabaja sigue valiendo');
  assert.deepEqual(buttons(true, 'waiting', false), { showStop: true, showSend: false }, 'esperando una respuesta el turno sigue abierto: Detener, como con Claude Code');
  assert.deepEqual(buttons(false, 'idle', true), { showStop: false, showSend: true }, 'sin CLI viva se ve, apagado por el cuadro');
  assert.deepEqual(buttons(false, 'busy', false), { showStop: false, showSend: false }, 'sin CLI viva no hay nada que detener');
  // Lo que no es "trabajando" no muestra Detener (06-11-2026): una pestana nueva de Codex o de Antigravity,
  // sin primer mensaje, esta `unknown`, y antes dibujaba un Detener sin nada que detener.
  assert.deepEqual(buttons(true, 'unknown', false), { showStop: false, showSend: false }, 'CLI sin estado (pestana nueva): ni Detener ni Enviar');
  assert.deepEqual(buttons(true, 'unknown', true), { showStop: false, showSend: true });
  assert.deepEqual(buttons(true, 'offline', false), { showStop: false, showSend: false }, 'sin proceso registrado todavia');
  assert.deepEqual(buttons(true, undefined, false), { showStop: false, showSend: false }, 'actividad todavia sin avisar');

  // El lugar de la derecha sale de los botones que pueden aparecer, no de los que se ven ahora:
  // asi el texto no salta al escribir la primera letra.
  assert.equal(actionSlots({ voiceButtons: 0, stop: false, suggestion: false }), 1, 'solo el lugar de Enviar');
  assert.equal(actionSlots({ voiceButtons: 0, stop: true, suggestion: false }), 2);
  assert.equal(actionSlots({ voiceButtons: 1, stop: false, suggestion: false }), 2);
  assert.equal(actionSlots({ voiceButtons: 1, stop: true, suggestion: false }), 3);
  assert.equal(actionSlots({ voiceButtons: 2, stop: false, suggestion: false }), 3, 'Antigravity: microfono y rayitas, uno al lado del otro');
  assert.equal(actionSlots({ voiceButtons: 0, stop: false, suggestion: true }), 2);

  // Cual de los botones es el de mantener apretado, y que modo arranca Espacio mantenido.
  assert.equal(isHoldControl('claude-hold-space'), true);
  assert.equal(isHoldControl('antigravity-dictation'), true);
  assert.equal(isHoldControl('antigravity-live'), false);
  assert.equal(isHoldControl('codex-live-f8'), false);
  assert.equal(isHoldControl(undefined), false);
  assert.equal(spaceHoldMode(claude.modes), 'dictation');
  assert.equal(spaceHoldMode(antigravity.modes), 'dictation', 'con los dos modos, Espacio dicta');
  assert.equal(spaceHoldMode([...antigravity.modes].reverse()), 'dictation', 'sin importar el orden');
  assert.equal(spaceHoldMode(codex.modes), 'live', 'Codex solo tiene la voz en vivo');
  // El boton de la voz en vivo ofrece Espacio solo donde Espacio la arranca: en Antigravity, dicta.
  const view = readFileSync(new URL('../../web/src/Composer.tsx', import.meta.url), 'utf8');
  assert.equal(view.match(/t\(control\.bySpace \? 'composer\.voice\.live' : 'composer\.voice\.liveButton'\)/g)?.length, 2);
  assert.equal(view.match(/'composer\.voice\.live'/g)?.length, 2, 'y en ningun otro lado');
  assert.ok(/bySpace: spaceHoldMode\(modes\) === mode/.test(readFileSync(new URL('../../web/src/useComposerVoice.ts', import.meta.url), 'utf8')));
  assert.equal(spaceHoldMode([]), null);
}

// ---------------------------------------------------------------------------
// El dictado apagado en la CLI (01-12-2026, §5.3.3): con las pantallas medidas, sin microfono
// ---------------------------------------------------------------------------

const hold = claudeBox.hold;
const WIDTHS = [120, 74, 45];
const off = (name, width = 120) => offScreens[`${name}_${width}`];
/** Una pantalla de la voz encendida, con el cursor donde la deja la CLI mientras graba: al principio de la caja. */
const on = (lines, before = '❯ ') => ({ lines, cursor: { row: 2, before } });
const TOGGLE = [...screens.CLAUDE_EMPTY.slice(0, 4), '  ⏸ plan mode on (shift+tab to cycle) · ● REC · tap to send'];

{
  // Control del fixture: el ancho, la caja y el cursor estan en todas, y los espacios no se ven en las lineas.
  assert.ok(hold !== undefined, 'Claude Code declara que su dictado se mantiene con una tecla');
  assert.equal(agyBox.hold, undefined, 'Antigravity arranca con un comando: no se mira nada');
  assert.equal(hold.eraseKey, '\x7f');
  for (const width of WIDTHS) {
    for (const name of ['OFF_EMPTY', 'OFF_SPACES_3', 'OFF_SPACES_29', 'OFF_TEXT', 'OFF_TEXT_SPACES_20', 'OFF_MIDDLE_SPACES_20', 'OFF_WRAPPED']) {
      const shot = off(name, width);
      assert.ok(shot !== undefined && shot.cursor !== null, `falta ${name} a ${width}`);
      assert.notEqual(boxText(claudeBox, shot.lines), null, `${name} a ${width}: se ve la caja`);
    }
    assert.equal(boxText(claudeBox, off('OFF_SPACES_29', width).lines), '', 'los espacios del final no se leen: hace falta el cursor');
  }
}

{
  // Cuantos espacios hay antes del cursor, dentro de la caja.
  for (const width of WIDTHS) {
    const run = (name) => spacesBeforeCursor(off(name, width).lines, off(name, width).cursor);
    assert.equal(run('OFF_EMPTY'), 1, 'la caja vacia: el hueco detras de la marca');
    assert.equal(run('OFF_SPACES_3'), 4);
    assert.equal(run('OFF_SPACES_29'), 30);
    assert.equal(run('OFF_TEXT'), 0);
    assert.equal(run('OFF_TEXT_SPACES_20'), 20, 'con texto antes, justo los escritos');
    assert.equal(run('OFF_MIDDLE_SPACES_20'), 20, 'con texto a los dos lados, tambien');
    assert.equal(run('OFF_TEXT_ERASED'), 0, 'veinte borrados y queda como antes');
  }
  const shot = off('OFF_SPACES_29');
  assert.equal(spacesBeforeCursor(shot.lines, null), null, 'sin cursor no se sabe');
  assert.equal(spacesBeforeCursor(shot.lines, { row: 1, before: ' '.repeat(40) }), null, 'el cursor sobre la regla no esta en la caja');
  assert.equal(spacesBeforeCursor(shot.lines, { row: 4, before: ' '.repeat(40) }), null, 'ni en el pie');
  assert.equal(spacesBeforeCursor(['sin caja', ''], { row: 0, before: '     ' }), null);
}

{
  // El cursor sale del emulador, con lo atenuado: un dictado a medias (atenuado) no son espacios.
  const rule = '─'.repeat(20);
  const read = async (replay) => {
    const screen = createPtyScreen(40, 5, replay);
    const shot = await screen.snapshot();
    screen.dispose();
    return shot;
  };
  let shot = await read(`${rule}\r\n❯ hola${' '.repeat(6)}\x1b7\r\n${rule}\x1b8`);
  assert.deepEqual(shot.cursor, { row: 1, before: `❯ hola${' '.repeat(6)}` }, 'los espacios del final, sin recortar');
  assert.equal(spacesBeforeCursor(shot.clean, shot.cursor), 6);
  // La CLI puede mover el cursor en vez de escribir los espacios: las celdas que nadie escribio tambien cuentan.
  shot = await read(`${rule}\r\n❯ hola\x1b[13G\x1b7\r\n${rule}\x1b8`);
  assert.equal(spacesBeforeCursor(shot.clean, shot.cursor), 6);
  shot = await read(`${rule}\r\n❯ \x1b[2mdictado a medias\x1b[22m\x1b7\r\n${rule}\x1b8`);
  assert.equal(boxText(claudeBox, shot.clean), '', 'lo atenuado no es texto de la caja');
  assert.equal(spacesBeforeCursor(shot.clean, shot.cursor), 0, 'pero tampoco son espacios');
  const gone = createPtyScreen(40, 5, 'x');
  gone.dispose();
  assert.deepEqual(await gone.snapshot(), { clean: [], faint: [], cursor: null }, 'soltada: ni lineas ni cursor');
}

{
  // Con el foco en la pestana, la 2.1.358 dibuja su cursor encima de la primera letra de la ayuda de su caja
  // vacia (26-12-2026, §5.3.1): para el dictado esa caja tambien esta vacia, y no tiene una letra que conservar.
  const boxOf = async (rows) => {
    const screen = createPtyScreen(focusedBox.COLS, rows.length, rows.join('\r\n'));
    const { clean } = await screen.snapshot();
    screen.dispose();
    return boxText(claudeBox, clean);
  };
  for (const name of ['EMPTY', 'AFTER_ERROR', 'NEW_CONVERSATION', 'QUEUED', 'SUGGESTION']) {
    assert.equal(await boxOf(focusedBox[name]), '', `${name}: nada escrito en la caja`);
  }
  assert.equal(await boxOf(focusedBox.CURSOR_ON_FIRST_LETTER), 'hola mundo', 'lo escrito, con el cursor encima, se lee entero');
  assert.equal(await boxOf(focusedBox.CURSOR_ON_ONLY_LETTER), 'x');
}

{
  // Que muestra la CLI con la tecla abajo.
  assert.equal(holdState(claudeBox, screens.CLAUDE_HOLDING), 'warmup', 'todavia no graba');
  for (const lines of [screens.CLAUDE_LISTENING, screens.CLAUDE_PROCESSING]) assert.equal(holdState(claudeBox, lines), 'recording');
  assert.equal(holdState(claudeBox, [...screens.CLAUDE_CLEARED.slice(0, 2), '❯ ▆', ...screens.CLAUDE_CLEARED.slice(3)]), 'recording', 'el medidor de nivel');
  for (const lines of [screens.CLAUDE_EMPTY, screens.CLAUDE_CLEARED, screens.CLAUDE_TYPED, screens.CLAUDE_NO_SPEECH]) {
    assert.equal(holdState(claudeBox, lines), 'none');
  }
  for (const width of WIDTHS) assert.equal(holdState(claudeBox, off('OFF_SPACES_29', width).lines), 'none');
  assert.equal(holdState(claudeBox, TOGGLE), 'toggle', 'el modo de un toque, segun su documentacion');
  const thread = ['● keep holding… y listening… y REC · tap to send lo dijo alguien en el hilo', ''];
  assert.equal(holdState(claudeBox, [...thread, ...screens.CLAUDE_EMPTY]), 'none', 'lo del hilo no cuenta');
}

/** Una tecla mantenida de mentira: un espacio cada 35 ms, y las pantallas se ven desde su momento. */
function holdWorld(timeline, { releaseAt = Infinity, erased = null, eraseRefused = false } = {}) {
  let clock = 0;
  let wiped = false;
  const writes = [];
  const states = [];
  return {
    writes,
    states,
    get clock() { return clock; },
    io: {
      snapshot: async () => {
        let current = timeline[0][1];
        for (const [at, shot] of timeline) if (at <= clock) current = shot;
        if (wiped && erased !== null) current = erased;
        return { clean: current.lines, cursor: current.cursor };
      },
      wait: async (ms) => { clock += ms; },
      now: () => clock,
      held: () => clock < releaseAt,
      typed: () => 1 + Math.floor(Math.min(clock, releaseAt) / 35),
      onState: (state) => states.push(state),
      write: async (keys) => {
        if (eraseRefused) return false;
        writes.push(keys);
        wiped = true;
        return true;
      },
      clear: async (keys) => { writes.push(keys); return true; },
    },
  };
}

/** La caja con N espacios y el resto igual que la medida a 120 columnas. */
const spaces = (count) => ({ lines: off('OFF_SPACES_29').lines, cursor: { row: 2, before: `❯${' '.repeat(count + 1)}` } });
/** Con la voz apagada, lo que se ve cada 35 ms. */
const typing = Array.from({ length: 200 }, (_, index) => [index * 35, spaces(index + 1)]);

{
  // Encendida, con los tiempos medidos el 06-11-2026 (154 ms hasta "keep holding…", 434 hasta "listening…").
  let world = holdWorld([[0, on(screens.CLAUDE_EMPTY, '❯  ')], [154, on(screens.CLAUDE_HOLDING, '❯   ')], [434, on(screens.CLAUDE_LISTENING, '❯ ▅')]]);
  assert.equal(await watchHold(claudeBox, world.io), 'recording');
  assert.deepEqual(world.states, ['warmup', 'recording']);
  assert.deepEqual(world.writes, [], 'mirar no escribe nada');

  // Encendida y atrasada: la CLI no dibujo nada en mas de un segundo, y los espacios tampoco se ven.
  world = holdWorld([[0, on(screens.CLAUDE_EMPTY)], [1_700, on(screens.CLAUDE_HOLDING)], [2_000, on(screens.CLAUDE_LISTENING)]]);
  assert.equal(await watchHold(claudeBox, world.io), 'recording', 'sin ver los espacios en la caja no se corta');

  // Apagada: se acumulan, y al segundo se sabe.
  world = holdWorld(typing);
  assert.equal(await watchHold(claudeBox, world.io), 'off');
  assert.ok(world.clock >= HOLD_TIMING.offMs && world.clock <= HOLD_TIMING.offMs + 200, `al segundo, no a los ${world.clock} ms`);
  assert.deepEqual(world.states, []);

  // Apagada y con un texto del usuario en la caja de la CLI: tambien.
  const withText = Array.from({ length: 60 }, (_, index) => [index * 35, { lines: off('OFF_TEXT_SPACES_20').lines, cursor: { row: 2, before: `❯ hola${' '.repeat(index + 1)}` } }]);
  assert.equal(await watchHold(claudeBox, holdWorld(withText).io), 'off');

  // Se suelta antes: no se decide nada, lo decide el final.
  world = holdWorld(typing, { releaseAt: 500 });
  assert.equal(await watchHold(claudeBox, world.io), 'released');
  // Ni si se suelta justo mientras se lee la pantalla que la daria por apagada.
  world = holdWorld(typing);
  let released = false;
  const during = { ...world.io, held: () => !released, snapshot: async () => { released = world.clock >= HOLD_TIMING.offMs; return world.io.snapshot(); } };
  assert.equal(await watchHold(claudeBox, during), 'released');

  // Una CLI que graba y lo dice con otras palabras (una version futura): los espacios no entran, y el dictado no se corta.
  const reworded = [...screens.CLAUDE_EMPTY.slice(0, 4), '  ⏸ plan mode on (shift+tab to cycle) · capturing'];
  world = holdWorld([[0, on(reworded, '❯    ')]]);
  assert.equal(await watchHold(claudeBox, world.io), 'unknown');
  assert.ok(world.clock >= HOLD_TIMING.watchMs, 'y se deja de mirar');
  // Ni con lo dictado apareciendo atenuado mientras se habla.
  const interim = Array.from({ length: 80 }, (_, index) => [index * 80, on(reworded, `❯ ${'palabra '.repeat(index + 1)}`)]);
  assert.equal(await watchHold(claudeBox, holdWorld(interim).io), 'unknown');
  // Ni con el cursor en otro lado.
  assert.equal(await watchHold(claudeBox, holdWorld([[0, { lines: off('OFF_SPACES_29').lines, cursor: { row: 0, before: ' '.repeat(60) } }]]).io), 'unknown');
  // Con la CLI avisando que falta mantener, esta encendida por mucho que se acumule.
  const stuck = typing.map(([at, shot]) => [at, { lines: screens.CLAUDE_HOLDING, cursor: shot.cursor }]);
  world = holdWorld(stuck);
  assert.equal(await watchHold(claudeBox, world.io), 'unknown');
  assert.deepEqual(world.states, ['warmup'], 'el estado se dice una vez');

  // El modo de un toque: se sabe en cuanto se ve.
  world = holdWorld([[0, on(screens.CLAUDE_EMPTY)], [70, on(TOGGLE)]]);
  assert.equal(await watchHold(claudeBox, world.io), 'toggle');
  assert.ok(world.clock < 300);
}

{
  const held = (extra = {}) => ({ typed: 29, heldMs: 1_015, state: 'none', before: '', ...extra });
  const ERASE = (count) => '\x7f'.repeat(count);

  // Sacar lo escrito: tantos borrados como espacios, y nada mas.
  let world = holdWorld([[0, spaces(29)]], { erased: off('OFF_EMPTY') });
  assert.equal(await undoHold(claudeBox, world.io, held(), HOLD_TIMING.settleMs), 'undone');
  assert.deepEqual(world.writes, [ERASE(29)]);
  assert.ok(world.clock >= HOLD_TIMING.settleMs, 'espera por si la CLI venia atrasada');

  // Con un texto del usuario en la caja de la CLI, nunca mas de los espacios que hay antes del cursor.
  world = holdWorld([[0, off('OFF_TEXT_SPACES_20')]], { erased: off('OFF_TEXT_ERASED') });
  assert.equal(await undoHold(claudeBox, world.io, held({ before: 'hola' }), 0), 'undone');
  assert.deepEqual(world.writes, [ERASE(20)], 'de 29 escritos entraron 20: no se come la palabra de antes');
  world = holdWorld([[0, off('OFF_MIDDLE_SPACES_20')]], { erased: off('OFF_TEXT_ERASED') });
  assert.equal(await undoHold(claudeBox, world.io, held({ typed: 12 }), 0), 'undone');
  assert.deepEqual(world.writes, [ERASE(12)], 'ni mas de los que escribio la app');
  world = holdWorld([[0, off('OFF_TEXT')]]);
  assert.equal(await undoHold(claudeBox, world.io, held(), 0), 'left', 'sin espacios antes del cursor no se borra nada');
  assert.deepEqual(world.writes, []);
  // Con la caja en blanco sobran borrados (medido: no hacen nada), tambien partida por el ancho.
  for (const width of WIDTHS) {
    world = holdWorld([[0, off('OFF_WRAPPED', width)]], { erased: off('OFF_EMPTY', width) });
    assert.equal(await undoHold(claudeBox, world.io, held({ typed: width + 30 }), 0), 'undone');
    assert.deepEqual(world.writes, [ERASE(width + 30)]);
  }

  // La CLI venia atrasada y si graba: no se escribe nada.
  world = holdWorld([[0, spaces(29)], [200, on(screens.CLAUDE_LISTENING)]]);
  assert.equal(await undoHold(claudeBox, world.io, held(), HOLD_TIMING.settleMs), 'recording');
  assert.deepEqual(world.writes, []);
  // Todavia dice "keep holding…": se espera a que lo quite.
  world = holdWorld([[0, { lines: screens.CLAUDE_HOLDING, cursor: spaces(3).cursor }], [700, spaces(3)]], { erased: off('OFF_EMPTY') });
  assert.equal(await undoHold(claudeBox, world.io, held({ typed: 3 }), 100), 'undone');
  assert.ok(world.clock >= 700);
  // Un dialogo tapa la caja: los borrados caerian en el.
  world = holdWorld([[0, { lines: ['Do you want to proceed?', '1. Yes'], cursor: null }]]);
  assert.equal(await undoHold(claudeBox, world.io, held(), 0), 'left');
  assert.deepEqual(world.writes, []);
  // La terminal ya no esta.
  world = holdWorld([[0, spaces(29)]], { eraseRefused: true });
  assert.equal(await undoHold(claudeBox, world.io, held(), 0), 'left');

  // Cancelar sin haber visto grabar: un Esc ahi interrumpe al agente (medido), asi que no sale ninguno.
  world = holdWorld([[0, spaces(12)]], { erased: off('OFF_EMPTY') });
  await cancelHeld(claudeBox, world.io, held({ typed: 12, heldMs: 400 }));
  assert.deepEqual(world.writes, [ERASE(12)], 'se sacan los espacios, sin Esc');
  // Y si era una CLI atrasada que si graba, se cancela de verdad.
  world = holdWorld([[0, on(screens.CLAUDE_EMPTY)], [250, on(screens.CLAUDE_LISTENING)]]);
  await cancelHeld(claudeBox, world.io, held({ typed: 3, heldMs: 100 }));
  assert.deepEqual(world.writes, ['\x1b']);
  // El modo de un toque quedo grabando: Esc cancela solo el dictado.
  world = holdWorld([[0, on(TOGGLE)]]);
  await cancelHeld(claudeBox, world.io, held({ typed: 2, heldMs: 70 }));
  assert.deepEqual(world.writes, ['\x1b']);

  // Al soltar en su modo de un toque puede quedar grabando sola, tambien si antes se la vio grabar: se cancela.
  for (const state of ['none', 'recording']) {
    world = holdWorld([[0, on(TOGGLE)]]);
    assert.deepEqual(await takeHeldDictation(claudeBox, world.io, held({ state })), { kind: 'off' });
    assert.deepEqual(world.writes, ['\x1b'], state);
  }
  // Al soltar. Apagada y sin que el vigilante llegara a verlo: lo mismo, con su aviso.
  world = holdWorld([[0, spaces(60)]], { erased: off('OFF_EMPTY') });
  assert.deepEqual(await takeHeldDictation(claudeBox, world.io, held({ typed: 60, heldMs: 2_100 })), { kind: 'off' });
  assert.deepEqual(world.writes, [ERASE(60)]);
  // Un toque corto: no se sabe si esta apagada. Se dice como se usa, y no quedan espacios.
  world = holdWorld([[0, spaces(6)]], { erased: off('OFF_EMPTY') });
  assert.deepEqual(await takeHeldDictation(claudeBox, world.io, held({ typed: 6, heldMs: 210 })), { kind: 'short' });
  assert.deepEqual(world.writes, [ERASE(6)]);
  // Un toque corto con la voz encendida: llego a decir "keep holding…" y no grabo.
  world = holdWorld([[0, { lines: screens.CLAUDE_HOLDING, cursor: spaces(4).cursor }], [300, spaces(4)]], { erased: off('OFF_EMPTY') });
  assert.deepEqual(await takeHeldDictation(claudeBox, world.io, held({ typed: 4, heldMs: 150, state: 'warmup' })), { kind: 'short' });
  assert.deepEqual(world.writes, [ERASE(4)]);
  // Encendida, mantenida de verdad, y nunca llego a grabar (el microfono): no es que este apagada.
  world = holdWorld([[0, spaces(0)]], { erased: off('OFF_EMPTY') });
  assert.deepEqual(await takeHeldDictation(claudeBox, world.io, held({ typed: 60, heldMs: 2_100, state: 'warmup' })), { kind: 'empty' });

  // Grabo y no oyo nada: como siempre, y sin escribir una tecla.
  world = holdWorld([[0, on(screens.CLAUDE_LISTENING)], [300, on(screens.CLAUDE_PROCESSING)], [800, on(screens.CLAUDE_NO_SPEECH)]]);
  assert.deepEqual(await takeHeldDictation(claudeBox, world.io, held({ state: 'recording', typed: 80, heldMs: 2_800 })), { kind: 'empty' });
  assert.deepEqual(world.writes, []);
  // Grabo: el texto sale, se vacia la caja y no se borra de a uno.
  let moved = false;
  world = holdWorld([[0, on(screens.CLAUDE_PROCESSING)], [600, on(screens.CLAUDE_TYPED)]]);
  const dictated = {
    ...world.io,
    snapshot: async () => (moved ? { clean: screens.CLAUDE_CLEARED, cursor: null } : world.io.snapshot()),
    clear: async (keys) => { world.writes.push(keys); moved = true; return true; },
  };
  assert.deepEqual(await takeHeldDictation(claudeBox, dictated, held({ state: 'recording', typed: 80, heldMs: 2_800 })), { kind: 'text', text: SPOKEN });
  assert.deepEqual(world.writes, [CLEAR.repeat(6)]);

  // Lo que el usuario tenia escrito en la caja de la CLI no es un dictado: con la voz apagada se queda ahi, sin los espacios.
  world = holdWorld([[0, off('OFF_TEXT_SPACES_20')]], { erased: off('OFF_TEXT_ERASED') });
  assert.deepEqual(await takeHeldDictation(claudeBox, world.io, held({ typed: 20, heldMs: 1_500, before: 'hola' })), { kind: 'off' });
  assert.deepEqual(world.writes, [ERASE(20)], 'ni se mueve al cuadro ni se vacia la caja');
  // Tampoco si los espacios le cayeron en medio: lo unico que cambio son ellos.
  world = holdWorld([[0, off('OFF_MIDDLE_SPACES_20')]], { erased: off('OFF_TEXT_ERASED') });
  assert.deepEqual(await takeHeldDictation(claudeBox, world.io, held({ typed: 20, heldMs: 700, before: 'holamundo' })), { kind: 'short' });
  assert.deepEqual(world.writes, [ERASE(20)]);
  // Sin haber visto la caja al arrancar no se sabe que habia: como siempre, se toma por dictado.
  world = holdWorld([[0, off('OFF_TEXT')]]);
  assert.deepEqual(await takeHeldDictation(claudeBox, { ...world.io, clear: async () => false }, held({ before: null })), { kind: 'kept' });
  // Pero si cambio, algo se dicto, aunque la CLI no lo haya dicho con las palabras de siempre.
  const said = [...off('OFF_TEXT').lines];
  said[2] = '❯ hola mundo';
  moved = false;
  const reworded = holdWorld([[0, { lines: said, cursor: { row: 2, before: '❯ hola mundo' } }]]);
  const io = {
    ...reworded.io,
    snapshot: async () => (moved ? { clean: off('OFF_EMPTY').lines, cursor: off('OFF_EMPTY').cursor } : reworded.io.snapshot()),
    clear: async () => { moved = true; return true; },
  };
  assert.deepEqual(await takeHeldDictation(claudeBox, io, held({ typed: 80, heldMs: 2_800, before: 'hola' })), { kind: 'text', text: 'hola mundo' });
  assert.deepEqual(reworded.writes, []);
}

{
  // El controlador cuenta lo que escribio, y sabe si la CLI dijo que graba.
  const log = [];
  let tick = null;
  let clock = 5_000;
  const cancelled = [];
  const build = (extra = {}) => new NativeVoiceController({
    capabilityOf: (terminalId) => capabilities.get(terminalId) ?? null,
    isAlive: () => true,
    write: (terminalId, data) => { log.push([terminalId, data]); return true; },
    repeatEvery: (callback) => { tick = callback; return 'timer'; },
    stopRepeating: () => { tick = null; },
    now: () => clock,
    onHoldCancelled: (terminalId, owner, held) => cancelled.push([terminalId, owner, held]),
    followCommand: () => new Promise(() => {}),
    ...extra,
  });
  const owner = {};
  let voice = build();
  assert.equal(voice.held('claude', owner, 'dictation'), null, 'sin nada en curso');
  assert.equal(await voice.start('claude', owner, 'dictation'), true);
  tick();
  tick();
  clock += 320;
  assert.deepEqual(voice.held('claude', owner, 'dictation'), { typed: 3, heldMs: 320, state: 'none', before: null });
  assert.equal(voice.held('claude', {}, 'dictation'), null, 'otra ventana no lo ve');
  assert.equal(voice.held('claude', owner, 'live'), null, 'ni otro modo');
  voice.noteHold('claude', {}, 'recording');
  assert.equal(voice.held('claude', owner, 'dictation').state, 'none', 'ni lo cambia');
  voice.noteHeldBox('claude', owner, 'hola');
  voice.noteHeldBox('claude', owner, 'otra cosa');
  assert.equal(voice.held('claude', owner, 'dictation').before, 'hola', 'lo de antes es lo primero que se vio');
  voice.noteHold('claude', owner, 'recording');
  voice.noteHold('claude', owner, 'warmup');
  assert.equal(voice.held('claude', owner, 'dictation').state, 'recording', 'no vuelve atras');

  // Cancelar lo que graba: Esc, como siempre.
  log.length = 0;
  assert.equal(voice.stopRecording('claude', owner, 'dictation', true), 'cancelled');
  assert.deepEqual(log, [['claude', '\x1b']]);
  assert.deepEqual(cancelled, []);

  // Cancelar sin haber visto grabar: ningun Esc, y se avisa a quien mira la pantalla. Soltar no avisa.
  for (const how of ['cancel', 'socket', 'terminal']) {
    log.length = 0;
    cancelled.length = 0;
    voice = build();
    assert.equal(await voice.start('claude', owner, 'dictation'), true);
    tick();
    if (how === 'cancel') voice.stopRecording('claude', owner, 'dictation', true);
    else if (how === 'socket') voice.releaseSocket(owner);
    else voice.releaseTerminal('claude');
    assert.deepEqual(log, [['claude', ' '], ['claude', ' ']], `${how}: sin Esc`);
    assert.deepEqual(cancelled, [['claude', owner, { typed: 2, heldMs: 0, state: 'none', before: null }]], how);
    assert.equal(voice.isActive('claude'), false);
  }
  log.length = 0;
  cancelled.length = 0;
  voice = build();
  await voice.start('claude', owner, 'dictation');
  assert.equal(voice.stopRecording('claude', owner, 'dictation'), 'recorded');
  assert.deepEqual([log, cancelled], [[['claude', ' ']], []]);
  // Al apagar el servidor no queda nadie que mire la pantalla.
  log.length = 0;
  voice = build();
  await voice.start('claude', owner, 'dictation');
  voice.dispose();
  assert.deepEqual([log, cancelled], [[['claude', ' ']], []], 'ni Esc ni aviso');
  // Antigravity y Codex no mantienen una tecla: lo de la tecla mantenida no corre.
  log.length = 0;
  voice = build();
  await voice.start('agy', owner, 'dictation');
  assert.equal(voice.held('agy', owner, 'dictation'), null);
  assert.equal(voice.stopRecording('agy', owner, 'dictation', true), 'following');
  assert.deepEqual([log, cancelled], [[['agy', '/voice dictate\r']], []]);
}

{
  // Lo que viaja: los dos finales nuevos, y ninguno inventado.
  const message = (outcome) => parseServerMessage(JSON.stringify({ type: 'agent.voice.text', terminalId: 't1', mode: 'dictation', outcome, text: '' }));
  for (const outcome of ['text', 'empty', 'kept', 'off', 'short']) assert.equal(message(outcome)?.outcome, outcome, outcome);
  assert.equal(message('apagado'), null);

  // El comando que lo enciende es de la CLI que lo tiene, y con "hold": la app mantiene una tecla.
  assert.deepEqual(voiceSetupFor('claude-code'), { turnOn: '/voice hold', language: '/config' });
  for (const agent of ['codex', 'opencode', 'antigravity', 'pi', null]) assert.equal(voiceSetupFor(agent), null);

  // El aviso con un boton se queda hasta que se usa o se cierra; los demas se van solos.
  assert.equal(voiceNoticeMs('off'), null);
  for (const notice of ['empty', 'kept', 'short']) assert.equal(voiceNoticeMs(notice), 5_000);
  assert.ok(voiceNoticeMs('asked') > 5_000, 'el que explica que sigue dura mas');
}

// ---------------------------------------------------------------------------
// El dictado con el microfono abierto (03-12-2026, §5.3.3): pantallas de Claude Code 2.1.335, voz sintetica
// ---------------------------------------------------------------------------

/** Una pantalla medida como la ve la app, con lo que haya por encima de la caja (el hilo), que la medicion no guarda. */
const shotOf = (fixture, above = []) => ({
  clean: [...above, ...fixture.clean],
  faint: [...above.map(() => ''), ...(fixture.faint ?? fixture.clean.map(() => ''))],
  cursor: fixture.cursor === null ? null : { row: fixture.cursor.row + above.length, before: fixture.cursor.before },
});
const shown = (fixture) => fixture.clean.join('\n');
const METER_CHARS = /[▁▂▃▄▅▆▇█]/;
/** Un turno anterior a la vista, por encima de la caja: su mensaje lleva la misma marca que la caja. */
const THREAD = ['❯ un mensaje anterior del hilo', '', '● ok', ''];
const UP = '\x1b[A';
const TRANSCRIBING = {
  LIVE_TRANSCRIBING: live.LIVE_TRANSCRIBING,
  LIVE_TRANSCRIBING_EMPTY: live.LIVE_TRANSCRIBING_EMPTY,
  LIVE_SILENCE_TRANSCRIBING: live.LIVE_SILENCE_TRANSCRIBING,
  LIVE_LONG_TRANSCRIBING: live.LIVE_LONG_TRANSCRIBING,
};

{
  // Al soltar, la 2.1.335 dice `Transcribing…`: la CLI sigue ocupada, tenga la caja lo que tenga.
  for (const [name, fixture] of Object.entries(TRANSCRIBING)) {
    // Control: en estas pantallas lo unico que lo dice es esa palabra. Ni las de la 2.1.318 ni el medidor.
    assert.ok(
      /Transcribing/.test(shown(fixture)) && !/listening|Voice: processing|keep holding/.test(shown(fixture)) && !METER_CHARS.test(shown(fixture)),
      `${name}: no es la pantalla que hace falta`,
    );
    assert.equal(dictationBusy(claudeBox, fixture.clean), true, `${name}: transcribiendo, sigue ocupada`);
    assert.equal(dictationBusy(claudeBox, shotOf(fixture, THREAD).clean), true, `${name}: tambien con un turno a la vista`);
  }
  for (const fixture of [live.LIVE_HOLDING, live.LIVE_LISTENING, live.LIVE_INTERIM_FIRST, live.LIVE_INTERIM_LAST, ...live.LIVE_LONG_RECORDING]) {
    assert.equal(dictationBusy(claudeBox, fixture.clean), true, `ocupada: ${fixture.clean[0].trim()} | ${fixture.clean.at(-1).trim()}`);
  }
  const idle = [live.LIVE_FINAL, live.LIVE_CLEARED, live.LIVE_LATE_FINAL, live.LIVE_NO_SPEECH, live.LIVE_LONG_FINAL, live.LIVE_LONG_MIDDLE, live.LIVE_LONG_TOP, live.LIVE_LONG_CLEARED];
  for (const fixture of idle) assert.equal(dictationBusy(claudeBox, fixture.clean), false, `libre: ${shown(fixture).slice(0, 200)}`);
  // La palabra dicha en el hilo no la deja ocupada: solo cuenta la linea de arriba de la caja.
  assert.equal(dictationBusy(claudeBox, ['● Transcribing… lo dijo alguien en el hilo', ...live.LIVE_FINAL.clean]), false);

  assert.equal(holdState(claudeBox, live.LIVE_HOLDING.clean), 'warmup');
  for (const fixture of [live.LIVE_LISTENING, live.LIVE_INTERIM_FIRST, live.LIVE_INTERIM_LAST, ...live.LIVE_LONG_RECORDING, ...Object.values(TRANSCRIBING)]) {
    assert.equal(holdState(claudeBox, fixture.clean), 'recording', `grabo: ${fixture.clean[0].trim()}`);
  }
  for (const fixture of idle) assert.equal(holdState(claudeBox, fixture.clean), 'none');

  // Lo que escribe mientras graba no esta atenuado: se lee como texto. Por eso no se toma mientras diga que sigue.
  const interim = boxText(claudeBox, live.LIVE_TRANSCRIBING.clean);
  assert.equal(interim, 'Hola, esta es una prueba del dictado con el código nuevo. (1, 2, 3, 4 y 5).');
  assert.equal(boxText(claudeBox, live.LIVE_FINAL.clean), live.LIVE_FINAL_TEXT);
  assert.notEqual(interim, live.LIVE_FINAL_TEXT, 'control: el texto final no es el que fue mostrando');
  assert.equal(boxText(claudeBox, live.LIVE_TRANSCRIBING_EMPTY.clean), '', 'y puede transcribir con la caja vacia');
  assert.equal(boxText(claudeBox, live.LIVE_INTERIM_FIRST.clean), 'Hola,█', 'grabando, el medidor va pegado a lo escrito');
}

{
  // Una caja con filas escondidas no se lee de una vez: lo que se ve no es el texto entero.
  for (const fixture of [live.LIVE_LONG_FINAL, live.LIVE_LONG_MIDDLE, live.LIVE_LONG_TOP, live.LIVE_LONG_TRANSCRIBING, ...live.LIVE_LONG_RECORDING.slice(1)]) {
    assert.equal(readClaudeCodeVoiceBox(fixture.clean), null);
    assert.equal(readClaudeCodeVoiceBox(shotOf(fixture, THREAD).clean), null);
    assert.equal(boxText(claudeBox, shotOf(fixture, THREAD).clean), null);
  }
  // Es lo que hacia el lector de la cola, que busca la ultima linea con la marca: con un turno a la vista tomaba el
  // mensaje del hilo, y con la caja subida al principio, las 7 filas que se ven (y la regla cortada por la cuenta,
  // y el pie) por el texto entero.
  assert.equal(readClaudeCodeBox(shotOf(live.LIVE_LONG_FINAL, THREAD).clean)?.[0], 'un mensaje anterior del hilo', 'control: el lector de la cola lee el hilo');
  const cut = readClaudeCodeBox(live.LIVE_LONG_TOP.clean) ?? [];
  assert.ok(cut.length >= 7 && cut[0].startsWith('Frase 1.') && cut.join(' ') !== live.LIVE_LONG_TEXT, 'control: y de la caja subida, lo que se ve por el texto entero');
  assert.ok(cut.some((row) => /plan mode on/.test(row)), 'control: hasta el pie, porque la regla con la cuenta no le parece una regla');
  // La caja que entra entera la leen los dos igual.
  for (const fixture of [live.LIVE_FINAL, live.LIVE_LATE_FINAL, live.LIVE_CLEARED, live.LIVE_LONG_CLEARED, live.LIVE_LONG_RECORDING[0]]) {
    assert.deepEqual(readClaudeCodeVoiceBox(fixture.clean), readClaudeCodeBox(fixture.clean));
    assert.deepEqual(readClaudeCodeVoiceBox(shotOf(fixture, THREAD).clean), readClaudeCodeBox(fixture.clean), 'el turno de arriba no cambia nada');
  }
  assert.equal(readClaudeCodeVoiceBox(live.LIVE_LONG_RECORDING[0].clean).length, 7, 'control: siete filas a la vista, sin esconder ninguna');

  // La ventana: cuantas filas esconde por arriba y por abajo, y donde empieza.
  const windowOf = (fixture, above = []) => {
    const shot = shotOf(fixture, above);
    return readClaudeCodeBoxWindow(shot.clean, shot.faint);
  };
  const sizes = (window) => [window.above, window.below, window.rows.length, window.top];
  assert.deepEqual(sizes(windowOf(live.LIVE_LONG_FINAL)), [7, 0, 7, 2]);
  assert.deepEqual(sizes(windowOf(live.LIVE_LONG_MIDDLE, THREAD)), [3, 4, 7, 2 + THREAD.length]);
  assert.deepEqual(sizes(windowOf(live.LIVE_LONG_TOP)), [0, 7, 7, 2]);
  assert.ok(windowOf(live.LIVE_LONG_TOP).rows[0].startsWith('Frase 1.'), 'la primera fila, sin la marca');
  // La cuenta de las escondidas va atenuada: sin ella no se sabe en que fila se esta, y no se adivina.
  assert.ok(live.LIVE_LONG_FINAL.faint.some((line) => /↑ 7 more/.test(line)) && !/more/.test(shown(live.LIVE_LONG_FINAL)), 'control: la cuenta solo esta en lo atenuado');
  assert.equal(readClaudeCodeBoxWindow(live.LIVE_LONG_FINAL.clean, []), null);
  // Las tres pantallas, juntadas por numero de fila, dan el texto que la app entrego en esa corrida.
  const rows = [];
  for (const fixture of [live.LIVE_LONG_FINAL, live.LIVE_LONG_MIDDLE, live.LIVE_LONG_TOP]) {
    const window = windowOf(fixture);
    window.rows.forEach((row, index) => {
      assert.ok(rows[window.above + index] === undefined || rows[window.above + index] === row, 'una fila vista dos veces dice lo mismo');
      rows[window.above + index] = row;
    });
  }
  assert.equal(rows.join(' '), live.LIVE_LONG_TEXT);
}

/** Como `dictationWorld`, con la pantalla entera (lo atenuado y el cursor) y la hora de cada escritura. */
function liveWorld(timeline, { cleared, above = [] } = {}) {
  let clock = 0;
  let done = false;
  const writes = [];
  const current = () => {
    if (done) return shotOf(cleared, above);
    let fixture = timeline[0][1];
    for (const [at, each] of timeline) if (at <= clock) fixture = each;
    return shotOf(fixture, above);
  };
  return {
    writes,
    get clock() { return clock; },
    io: {
      screen: async () => current().clean,
      view: async () => current(),
      snapshot: async () => current(),
      wait: async (ms) => { clock += ms; },
      now: () => clock,
      write: async () => { throw new Error('aca no se le escribe otra cosa a la CLI'); },
      clear: async (keys) => {
        writes.push({ at: clock, keys });
        if (cleared !== undefined) done = true;
        return true;
      },
    },
  };
}
/** Una tecla que se mantuvo y con la que la CLI grabo. */
const RECORDED = { typed: 200, heldMs: 7_000, state: 'recording', before: '' };

{
  // Lo medido, de punta a punta: al soltar sigue escribiendo, dice `Transcribing…` y recien despues deja el texto
  // final. Se entrega ese, y a la caja no se le toca hasta entonces: sacarle el texto a medias le hace descartar el final.
  for (const above of [[], THREAD]) {
    const world = liveWorld([[0, live.LIVE_INTERIM_LAST], [264, live.LIVE_TRANSCRIBING], [698, live.LIVE_FINAL]], { cleared: live.LIVE_CLEARED, above });
    assert.deepEqual(await takeHeldDictation(claudeBox, world.io, RECORDED), { kind: 'text', text: live.LIVE_FINAL_TEXT });
    assert.deepEqual(world.writes.map((write) => write.keys), [CLEAR.repeat(4)], 'una fila: una tanda corta');
    assert.ok(world.writes[0].at >= 698, `no le escribe mientras transcribe (escribio a los ${world.writes[0].at} ms)`);
  }
}
{
  // Lo que le paso al usuario: solto, la CLI se quedo transcribiendo con la caja vacia mas del plazo de gracia, y el
  // texto llego despues. Antes la app decia "No se detecto voz" y el dictado quedaba en la CLI.
  const late = 264 + DICTATION_TIMING.emptyGraceMs + 2_500;
  const world = liveWorld([[0, live.LIVE_LISTENING], [264, live.LIVE_TRANSCRIBING_EMPTY], [late, live.LIVE_LATE_FINAL]], { cleared: live.LIVE_CLEARED });
  assert.deepEqual(await takeHeldDictation(claudeBox, world.io, RECORDED), { kind: 'text', text: live.LIVE_LATE_FINAL_TEXT });
  assert.ok(world.clock >= late && world.writes.length === 1);
}
{
  // En silencio tambien transcribe, y despues lo dice: vacio enseguida, sin escribir nada.
  const world = liveWorld([[0, live.LIVE_LISTENING], [210, live.LIVE_SILENCE_TRANSCRIBING], [432, live.LIVE_NO_SPEECH]]);
  assert.deepEqual(await takeDictation(claudeBox, world.io), { kind: 'empty' });
  assert.deepEqual(world.writes, []);
  assert.ok(world.clock >= 432 && world.clock < 432 + DICTATION_TIMING.emptyGraceMs, 'con el aviso de la CLI no se espera el plazo de gracia');
}
{
  // Una CLI que no termina nunca de transcribir: no se cuelga. Con la caja vacia no se oyo nada; con el texto a
  // medias a la vista, decir eso seria mentira: queda en la CLI, y se dice.
  let world = liveWorld([[0, live.LIVE_TRANSCRIBING_EMPTY]]);
  assert.deepEqual(await takeDictation(claudeBox, world.io), { kind: 'empty' });
  assert.ok(world.clock >= DICTATION_TIMING.totalMs && world.clock < DICTATION_TIMING.totalMs + 1_000);
  world = liveWorld([[0, live.LIVE_TRANSCRIBING]]);
  assert.deepEqual(await takeDictation(claudeBox, world.io), { kind: 'kept' });
  assert.deepEqual(world.writes, [], 'y sin tocarle la caja');
}

/**
 * La caja de Claude Code con un texto de mas filas de las que muestra, como se midio el 03-12-2026 (2.1.335):
 *  - corta las filas en los espacios, a cuatro columnas menos que el ancho;
 *  - muestra `visible` filas con el cursor en la del medio cuando puede, y cuenta las escondidas en sus reglas,
 *    atenuado;
 *  - la flecha sube el cursor una fila sin cambiarlo de columna, y en la primera trae el historial (aca se anota:
 *    es lo que no puede pasar);
 *  - Ctrl+U borra de la fila del cursor lo que hay antes de el, y Ctrl+K lo que hay desde el: un par se lleva una
 *    fila de pantalla, desde arriba o desde abajo;
 *  - una escritura con teclas de vaciar de 64 bytes o mas no hace nada (28 pares borran, 32 no); las flechas no
 *    tienen ese tope (22 en una escritura suben 22 filas).
 * Que dibuja lo mismo que la CLI se comprueba mas abajo contra las tres pantallas medidas.
 */
function longBox(text, { cols = 80, visible = 7 } = {}) {
  let value = text;
  let history = false;
  let ignored = 0;
  const wrap = () => {
    const rows = [];
    let row = '';
    for (const word of value.split(' ')) {
      if (row !== '' && row.length + 1 + word.length > cols - 4) {
        rows.push(row);
        row = word;
      } else row = row === '' ? word : `${row} ${word}`;
    }
    rows.push(row);
    return rows;
  };
  let cursor = { row: wrap().length - 1, col: wrap().at(-1).length };
  const spot = (rows) => {
    const row = Math.min(cursor.row, rows.length - 1);
    return { row, col: Math.min(cursor.col, rows[row].length) };
  };
  const press = (key) => {
    const rows = wrap();
    const at = spot(rows);
    if (key === UP) {
      if (at.row === 0) history = true;
      else cursor = { row: at.row - 1, col: cursor.col };
      return;
    }
    rows[at.row] = key === '\x15' ? rows[at.row].slice(at.col) : rows[at.row].slice(0, at.col);
    const gone = rows[at.row].trim() === '';
    value = rows.map((row) => row.trim()).filter((row) => row !== '').join(' ');
    const left = wrap();
    // Sin su fila, el cursor queda al principio de la que sigue; si era la ultima, al final de la anterior.
    if (!gone) cursor = { row: at.row, col: key === '\x15' ? 0 : at.col };
    else if (at.row < left.length && value !== '') cursor = { row: at.row, col: 0 };
    else cursor = { row: left.length - 1, col: left.at(-1).length };
  };
  return {
    get value() { return value; },
    set value(next) { value = next; },
    get rows() { return value === '' ? 0 : wrap().length; },
    get history() { return history; },
    get ignored() { return ignored; },
    write(keys) {
      const parts = keys.match(/\x1b\[A|\x15|\x0b/g) ?? [];
      assert.equal(parts.join(''), keys, `a la caja solo le llegan flechas y teclas de vaciar: ${JSON.stringify(keys)}`);
      if (parts.some((part) => part !== UP) && keys.length >= 64) {
        ignored += 1;
        return;
      }
      for (const part of parts) press(part);
    },
    render() {
      const rows = wrap();
      const at = spot(rows);
      const count = Math.min(visible, rows.length);
      const top = Math.max(0, Math.min(at.row - Math.floor(visible / 2), rows.length - count));
      const below = rows.length - top - count;
      const line = (index) => (index === 0 ? `❯ ${rows[0]}` : `  ${rows[index]}`);
      const rule = (arrow, hidden) =>
        hidden === 0
          ? ['─'.repeat(cols), '']
          : [`───${' '.repeat(`${arrow} ${hidden} more`.length + 2)}`.padEnd(cols, '─'), `    ${arrow} ${hidden} more`];
      const [topRule, topFaint] = rule('↑', top);
      const [bottomRule, bottomFaint] = rule('↓', below);
      const box = Array.from({ length: count }, (_, index) => line(top + index).trimEnd());
      return {
        clean: ['', topRule, ...box, bottomRule, '', '  ⏸ plan mode on (shift+tab to cycle)'],
        faint: ['', topFaint, ...box.map(() => ''), bottomFaint, '', ''],
        cursor: { row: 2 + at.row - top, before: line(at.row).slice(0, 2 + at.col) },
      };
    },
  };
}

/** Una pty con esa caja: lo que la app escribe le llega, y entre una lectura y la siguiente corre el reloj. */
function boxWorld(box, { above = [], afterWrite = () => {}, refuse = () => false } = {}) {
  let clock = 0;
  const writes = [];
  const typed = [];
  const shot = () => {
    const drawn = box.render();
    return {
      clean: [...above, ...drawn.clean],
      faint: [...above.map(() => ''), ...drawn.faint],
      cursor: { row: drawn.cursor.row + above.length, before: drawn.cursor.before },
    };
  };
  return {
    writes,
    typed,
    get clock() { return clock; },
    get arrows() { return writes.filter((keys) => keys.startsWith(UP)); },
    get clears() { return writes.filter((keys) => !keys.startsWith(UP)); },
    io: {
      snapshot: async () => shot(),
      wait: async (ms) => { clock += ms; },
      now: () => clock,
      // Lo que no son flechas ni teclas de vaciar (un Esc, un borrado): se anota aparte, y no tiene que haber.
      write: async (keys) => { typed.push(keys); return true; },
      clear: async (keys) => {
        if (refuse(keys, writes)) return false;
        writes.push(keys);
        box.write(keys);
        afterWrite(keys, writes.length);
        return true;
      },
    },
  };
}
/** Un texto que ocupa justo esas filas en una caja de ese ancho. */
function textOfRows(count, cols) {
  const words = [];
  for (let index = 1; ; index += 1) {
    words.push(`palabra${index}`);
    if (longBox(words.join(' '), { cols }).rows > count) return words.slice(0, -1).join(' ');
  }
}

{
  // Control del modelo: dibuja las tres pantallas medidas, letra por letra, con lo atenuado y el cursor.
  const box = longBox(live.LIVE_LONG_TEXT);
  assert.equal(box.rows, 14);
  assert.deepEqual(box.render(), shotOf(live.LIVE_LONG_FINAL), 'el final, con el cursor abajo');
  box.write(UP.repeat(7));
  assert.deepEqual(box.render(), shotOf(live.LIVE_LONG_MIDDLE), 'siete flechas: el cursor en el medio de la ventana');
  box.write(UP.repeat(4));
  assert.deepEqual(box.render(), shotOf(live.LIVE_LONG_TOP), 'cuatro mas: la primera fila a la vista');
  assert.equal(box.history, false);
  // Y las tandas, como se midieron: 32 pares en una escritura no borran nada, 28 si.
  box.write(CLEAR.repeat(32));
  assert.deepEqual([box.rows, box.ignored], [14, 1]);
  box.write(CLEAR.repeat(28));
  assert.deepEqual([box.rows, box.value], [0, '']);
  // En la primera fila la flecha trae el historial: es lo que la app no puede hacer nunca.
  const top = longBox('una sola fila');
  top.write(UP);
  assert.equal(top.history, true);
}

{
  // El dictado del usuario con el panel oculto: la CLI muestra 7 filas de 14. Se lee entero subiendo el cursor, y
  // recien entonces se vacia. Las mismas teclas que se midieron con la CLI de verdad: 7 flechas, 4 flechas, y una tanda.
  for (const above of [[], THREAD]) {
    const box = longBox(live.LIVE_LONG_TEXT);
    const world = boxWorld(box, { above });
    assert.deepEqual(await takeHeldDictation(claudeBox, world.io, RECORDED), { kind: 'text', text: live.LIVE_LONG_TEXT });
    assert.deepEqual(world.writes, [UP.repeat(7), UP.repeat(4), CLEAR.repeat(16)]);
    assert.deepEqual([box.value, box.history, box.ignored, world.typed], ['', false, 0, []], 'la caja queda vacia, sin tocar el historial');
  }
}
{
  // Una terminal alta, con un texto de 70 filas en una caja que muestra 17: se lee igual, y se vacia de a tandas
  // que la CLI atiende (una sola, larga, no borraria nada), todas las que hagan falta mientras la caja se achique.
  const spoken = textOfRows(70, 120);
  const box = longBox(spoken, { cols: 120, visible: 17 });
  assert.equal(box.rows, 70, 'control: el texto ocupa 70 filas');
  const world = boxWorld(box);
  assert.deepEqual(await takeHeldDictation(claudeBox, world.io, RECORDED), { kind: 'text', text: spoken });
  assert.deepEqual([box.value, box.history, box.ignored], ['', false, 0]);
  assert.ok(world.clears.length >= 5 && world.clears.every((keys) => keys.length < 64), `tandas de vaciar: ${world.clears.map((keys) => keys.length)}`);
  assert.ok(world.arrows.length >= 5 && world.arrows.every((keys) => keys.length <= 10 * UP.length), `subidas de a pocas: ${world.arrows.map((keys) => keys.length / UP.length)}`);
}
{
  // Con cualquier largo y cualquier alto de caja (3 filas a la vista con 12 de terminal, 7 con 24, 10 con 30, 17
  // con 45): llega entero, la caja queda vacia y la flecha nunca se aprieta en la primera fila.
  for (const visible of [3, 7, 10, 17]) {
    for (let count = visible + 1; count <= visible + 24; count += 1) {
      const spoken = textOfRows(count, 80);
      const box = longBox(spoken, { visible });
      assert.equal(box.rows, count);
      const world = boxWorld(box);
      const outcome = await takeHeldDictation(claudeBox, world.io, RECORDED);
      assert.deepEqual(outcome, { kind: 'text', text: spoken }, `${count} filas con ${visible} a la vista: ${outcome.kind}`);
      assert.deepEqual([box.value, box.history, box.ignored], ['', false, 0], `${count} filas con ${visible} a la vista`);
    }
  }
}
{
  // Quince filas que entran en la caja: no hay nada que subir, pero la tanda de vaciar tampoco puede ser de una
  // pasada por fila (32 pares, 64 bytes): la CLI la ignora, y el dictado quedaba en su caja.
  const spoken = textOfRows(15, 120);
  const box = longBox(spoken, { cols: 120, visible: 17 });
  assert.ok(box.rows === 15 && readClaudeCodeVoiceBox(box.render().clean).length === 15, 'control: quince filas, todas a la vista');
  const world = boxWorld(box);
  assert.deepEqual(await takeHeldDictation(claudeBox, world.io, RECORDED), { kind: 'text', text: spoken });
  assert.deepEqual([box.value, box.ignored, world.arrows], ['', 0, []]);
  assert.ok(world.clears.every((keys) => keys.length < 64));
}
{
  // Si algo no cierra, no se vacia nada: el texto queda en la CLI, entero, y se dice.
  // 1. El texto cambia mientras se lee: una fila ya vista dice otra cosa.
  let box = longBox(live.LIVE_LONG_TEXT);
  let world = boxWorld(box, {
    afterWrite: (_keys, count) => {
      if (count === 1) box.value = `${box.value.slice(0, box.value.lastIndexOf('mientras'))}MIENTRAS${box.value.slice(box.value.lastIndexOf('mientras') + 8)}`;
    },
  });
  assert.deepEqual(await takeHeldDictation(claudeBox, world.io, RECORDED), { kind: 'kept' });
  assert.deepEqual([world.clears, box.rows, box.history], [[], 14, false], 'ni una tecla de vaciar');
  assert.ok(box.value.includes('MIENTRAS'), 'control: el texto cambio');

  // 2. Le crecen filas mientras se lee.
  box = longBox(live.LIVE_LONG_TEXT);
  world = boxWorld(box, {
    afterWrite: (_keys, count) => {
      if (count === 1) box.value = `${box.value} ${'y sigue llegando texto '.repeat(6).trim()}`;
    },
  });
  assert.deepEqual(await takeHeldDictation(claudeBox, world.io, RECORDED), { kind: 'kept' });
  assert.ok(world.clears.length === 0 && box.rows > 14 && box.history === false);

  // 3. El cursor no esta al final (alguien lo subio): lo de abajo no se llega a ver subiendo. No se escribe nada.
  box = longBox(live.LIVE_LONG_TEXT);
  box.write(UP.repeat(7));
  world = boxWorld(box);
  assert.deepEqual(await takeHeldDictation(claudeBox, world.io, RECORDED), { kind: 'kept' });
  assert.deepEqual([world.writes, box.rows], [[], 14]);

  // 4. La terminal ya no acepta escrituras: no se insiste.
  box = longBox(live.LIVE_LONG_TEXT);
  world = boxWorld(box, { refuse: () => true });
  assert.deepEqual(await takeHeldDictation(claudeBox, world.io, RECORDED), { kind: 'kept' });
  assert.deepEqual([world.writes, box.rows], [[], 14]);

  // 5. Un texto largo que ya estaba en la caja, con una tecla con la que la CLI no grabo: es del usuario. Ni se
  //    sube el cursor ni se vacia.
  box = longBox(live.LIVE_LONG_TEXT);
  world = boxWorld(box);
  assert.deepEqual(await takeHeldDictation(claudeBox, world.io, { typed: 60, heldMs: 2_100, state: 'none', before: live.LIVE_LONG_TEXT }), { kind: 'off' });
  assert.deepEqual([world.writes, world.typed, box.value], [[], [], live.LIVE_LONG_TEXT]);

  // 6. Sin la pantalla entera (lo atenuado y el cursor) no hay como saber en que fila se esta: no se intenta.
  box = longBox(live.LIVE_LONG_TEXT);
  world = boxWorld(box);
  const blind = { screen: async () => (await world.io.snapshot()).clean, wait: world.io.wait, now: world.io.now, clear: world.io.clear };
  assert.deepEqual(await takeDictation(claudeBox, blind), { kind: 'empty' });
  assert.deepEqual([world.writes, box.value], [[], live.LIVE_LONG_TEXT]);
  assert.ok(world.clock >= DICTATION_TIMING.totalMs, 'como un dialogo que tapa la caja: espera el plazo entero');
}

{
  // Lo que se le muestra al usuario mientras habla: lo que la CLI lleva escrito, sin el medidor.
  const partial = (fixture, known = new Map()) => partialOf(claudeBox, shotOf(fixture), known);
  assert.equal(partial(live.LIVE_HOLDING), null, 'todavia no graba');
  assert.equal(partial(live.LIVE_FINAL), null, 'ni despues: lo que quedo en la caja ya no es para mostrar');
  assert.equal(partial(live.LIVE_LISTENING), '', 'grabando sin haber entendido nada: solo el medidor');
  assert.ok(METER_CHARS.test(shown(live.LIVE_INTERIM_FIRST)) && METER_CHARS.test(shown(live.LIVE_INTERIM_LAST)), 'control: las pantallas traen el medidor');
  assert.equal(partial(live.LIVE_INTERIM_FIRST), 'Hola,');
  assert.equal(partial(live.LIVE_INTERIM_LAST), 'Hola, esta es una prueba del dictado con el código nuevo. (1, 2, 3, 4 y');
  assert.equal(partial(live.LIVE_INTERIM_LAST, new Map()), partialOf(claudeBox, shotOf(live.LIVE_INTERIM_LAST, THREAD), new Map()), 'con un turno a la vista, lo mismo');

  // Cuando el dictado pasa de lo que la caja muestra, las primeras filas se esconden: se siguen contando con lo
  // que decian. Nueve pantallas de la misma grabacion, de 7 filas a la vista a 7 escondidas.
  const recording = live.LIVE_LONG_RECORDING;
  assert.ok(recording.length >= 8 && readClaudeCodeVoiceBox(recording[0].clean) !== null && recording.slice(1).every((fixture) => /↑ \d+ more/.test((fixture.faint ?? []).join('\n'))), 'control: la primera entra entera y las demas esconden filas');
  const known = new Map();
  let last = '';
  for (const [index, fixture] of recording.entries()) {
    const text = partial(fixture, known);
    assert.ok(text.startsWith('Frase 1. Este dictado largo tiene que pasar de las 7 filas'), `pantalla ${index}: sigue empezando por el principio`);
    assert.ok(!METER_CHARS.test(text), `pantalla ${index}: sin el medidor, tampoco el que quedo en una fila que ya no es la ultima`);
    assert.ok(text.length > last.length, `pantalla ${index}: va creciendo`);
    last = text;
  }
  const alone = partial(recording.at(-1));
  assert.ok(!alone.startsWith('Frase 1.') && alone.length < last.length - 400, 'control: la ultima pantalla sola no trae el principio');
  assert.ok(last.endsWith(alone) && Math.abs(last.length - live.LIVE_LONG_TEXT.length) < 20, `casi todo el dictado (${last.length} de ${live.LIVE_LONG_TEXT.length})`);
  // Si el texto se achica (la CLI corrige lo que entendio) y vuelve a pasar de lo que la caja muestra, lo que se
  // escondio del texto anterior no vuelve: de las filas que no se vieron esta vez no se sabe nada.
  assert.equal(partial(live.LIVE_INTERIM_FIRST, known), 'Hola,');
  assert.equal(partial(recording.at(-1), known), `Hola, ${alone}`);
}

/**
 * Una tecla abajo de mentira para `followDictation`: las pantallas desde su momento, y cuando se suelta. Leer la
 * pantalla lleva un rato, como en la app, y devuelve lo que habia al empezar a leer.
 */
function followWorld(timeline, releaseAt, readMs = 40) {
  let clock = 0;
  const partials = [];
  return {
    partials,
    get clock() { return clock; },
    io: {
      snapshot: async () => {
        let fixture = timeline[0][1];
        for (const [at, each] of timeline) if (at <= clock) fixture = each;
        clock += readMs;
        return shotOf(fixture);
      },
      wait: async (ms) => { clock += ms; },
      held: () => clock < releaseAt,
      onPartial: (text) => partials.push({ at: clock, text }),
    },
  };
}

{
  // Seguir el dictado: cada cambio una vez, en orden, y nada despues de soltar (ahi la caja ya no es para mostrar).
  // Con 40 ms de lectura y 100 de espera se mira a los 0, 140, 280, 420, 560, 700 y 840 ms.
  const timeline = [[0, live.LIVE_LISTENING], [300, live.LIVE_INTERIM_FIRST], [600, live.LIVE_INTERIM_LAST], [900, live.LIVE_TRANSCRIBING], [1_300, live.LIVE_FINAL]];
  const texts = ['Hola,', 'Hola, esta es una prueba del dictado con el código nuevo. (1, 2, 3, 4 y'];
  let world = followWorld(timeline, 800);
  await followDictation(claudeBox, world.io, 100);
  assert.deepEqual(world.partials, [{ at: 460, text: texts[0] }, { at: 740, text: texts[1] }], 'sin un primer aviso vacio, y sin repetir lo que no cambio');
  assert.ok(world.clock >= 800 && world.clock < 1_000, 'termina al soltar');
  // Soltar mientras se lee la pantalla (a los 720, con la lectura de los 700 en curso): lo que se vio con la tecla
  // ya suelta no se publica.
  world = followWorld(timeline, 720);
  await followDictation(claudeBox, world.io, 100);
  assert.deepEqual(world.partials, [{ at: 460, text: texts[0] }]);
  // Con la tecla todavia abajo, lo que la CLI deja en la caja al terminar no se publica: eso ya no es "a medias".
  world = followWorld(timeline, 2_000);
  await followDictation(claudeBox, world.io, 100);
  assert.deepEqual(world.partials.map((entry) => entry.text), [...texts, 'Hola, esta es una prueba del dictado con el código nuevo. (1, 2, 3, 4 y 5).']);
  assert.ok(world.clock >= 2_000 && !world.partials.some((entry) => entry.text === live.LIVE_FINAL_TEXT));
  // Mira seguido, pero no en cada vuelta del reloj.
  assert.ok(FOLLOW_POLL_MS >= 60 && FOLLOW_POLL_MS <= 250);

  // Solo lo declara la CLI que escribe mientras graba. Antigravity deja el texto al final: como siempre.
  assert.equal(claudeBox.interim, true);
  assert.equal(typeof claudeBox.long?.readWindow, 'function');
  assert.equal(claudeBox.long.upKey, UP);
  assert.deepEqual([agyBox.interim, agyBox.long], [undefined, undefined]);
  // Y el servidor lo sigue solo de una CLI que lo declara y a la que se vio grabar.
  const socket = readFileSync(new URL('../src/terminal-socket.ts', import.meta.url), 'utf8');
  assert.ok(/if \(verdict === 'recording' && spec\.interim === true\) \{\s*await followDictation\(/.test(socket), 'terminal-socket.ts: followDictation solo grabando y con `interim`');
  assert.equal(socket.match(/followDictation\(/g).length, 1);
}

{
  // Lo que viaja: el texto a medias, que puede ser vacio.
  const partial = (fields) => parseServerMessage(JSON.stringify({ type: 'agent.voice.partial', terminalId: 't1', mode: 'dictation', text: 'hola', ...fields }));
  assert.deepEqual(partial({}), { type: 'agent.voice.partial', terminalId: 't1', mode: 'dictation', text: 'hola' });
  assert.equal(partial({ text: '' })?.text, '');
  for (const bad of [{ terminalId: '' }, { terminalId: 7 }, { mode: 'otro' }, { text: 7 }, { text: null }]) assert.equal(partial(bad), null, JSON.stringify(bad));

  // El cuadro lo muestra solo de un dictado abierto en la pestana que se ve.
  const message = { terminalId: 't1', mode: 'dictation' };
  for (const phase of ['listening', 'transcribing']) assert.equal(acceptsPartial({ phase, mode: 'dictation', terminalId: 't1' }, message), true, phase);
  assert.equal(acceptsPartial({ phase: 'idle', mode: null, terminalId: 't1' }, message), false, 'sin dictado: uno que llega tarde, despues de cancelar');
  assert.equal(acceptsPartial({ phase: 'idle', mode: 'dictation', terminalId: 't1' }, message), false);
  assert.equal(acceptsPartial({ phase: 'listening', mode: 'dictation', terminalId: 't2' }, message), false, 'otra pestana');
  assert.equal(acceptsPartial({ phase: 'listening', mode: 'dictation', terminalId: null }, message), false);
  assert.equal(acceptsPartial({ phase: 'listening', mode: 'live', terminalId: 't1' }, message), false, 'la voz en vivo no dicta al cuadro');
  assert.equal(acceptsPartial({ phase: 'listening', mode: 'dictation', terminalId: 't1' }, { terminalId: 't1', mode: 'live' }), false);

  // Y lo pinta donde va a quedar el texto final, con la misma separacion: al llegar, nada se mueve.
  const cases = [
    ['', 0, 0],
    ['antes despues', 5, 5],
    ['antes despues', 6, 6],
    ['antes', 5, 5],
    ['despues', 0, 0],
    ['una linea\n', 10, 10],
    ['cambia esto por lo dictado', 7, 11],
  ];
  for (const [value, start, end] of cases) {
    const preview = dictationPreview(value, start, end, 'uno dos');
    assert.deepEqual(preview, { before: value.slice(0, start), partial: dictationInsertion(value, start, end, 'uno dos'), after: value.slice(end) }, JSON.stringify(value));
    assert.ok(preview.partial.includes('uno dos'));
  }
  assert.deepEqual(dictationPreview('antes despues', 5, 5, 'uno dos'), { before: 'antes', partial: ' uno dos', after: ' despues' });
  assert.deepEqual(dictationPreview('antes despues', 5, 5, '  uno dos '), { before: 'antes', partial: ' uno dos', after: ' despues' }, 'como el texto final, sin espacios en los extremos');
  assert.deepEqual(dictationPreview('corto', 40, 2, 'uno'), { before: 'co', partial: ' uno', after: '' }, 'una seleccion fuera de rango o al reves no rompe');
  for (const nothing of ['', '   ', '\n']) assert.equal(dictationPreview('antes', 5, 5, nothing), null, 'sin nada entendido todavia no se pinta nada');
  const composer = readFileSync(new URL('../../web/src/Composer.tsx', import.meta.url), 'utf8');
  const hook = readFileSync(new URL('../../web/src/useComposerVoice.ts', import.meta.url), 'utf8');
  assert.ok(/dictationPreview\(/.test(composer) && /className="composer-dictation"/.test(composer), 'Composer.tsx pinta el dictado en curso');
  assert.ok(/message\.type === 'agent\.voice\.partial'/.test(hook) && /acceptsPartial\(/.test(hook), 'useComposerVoice.ts lo recibe');
}

{
  // Una pestana que se engancha sin estar a la vista (el panel oculto) no puede medirse: toma lo ultimo que midio
  // otra de su grupo, y no el 80x24 con el que nace la terminal, que dejaba una CLI con 7 filas de caja.
  assert.deepEqual(parseTerminalSize('74x37'), { cols: 74, rows: 37 });
  assert.deepEqual(parseTerminalSize(formatTerminalSize({ cols: 212, rows: 58 })), { cols: 212, rows: 58 });
  for (const bad of ['', '80', '80x', 'x24', '80x24x3', 'axb', '0x0', '19x24', '80x4', '501x40', '80x201', '8e1x24', '-80x24', '80.5x24']) {
    assert.equal(parseTerminalSize(bad), null, bad);
  }
  assert.equal(recallTerminalSize('check-voz'), null, 'sin nada medido no se inventa un tamano');
  rememberTerminalSize('check-voz', { cols: 74, rows: 37 });
  assert.deepEqual(recallTerminalSize('check-voz'), { cols: 74, rows: 37 });
  rememberTerminalSize('check-voz', { cols: 2, rows: 1 });
  assert.deepEqual(recallTerminalSize('check-voz'), { cols: 74, rows: 37 }, 'una medida rota (una caja sin lugar) no pisa la buena');
  rememberTerminalSize('check-voz', { cols: 120, rows: 45 });
  assert.deepEqual(recallTerminalSize('check-voz'), { cols: 120, rows: 45 });
  assert.equal(recallTerminalSize('check-otro-grupo'), null, 'cada grupo, lo suyo: una consola no mide lo que la CLI');
  const view = readFileSync(new URL('../../web/src/TerminalView.tsx', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../../web/src/App.tsx', import.meta.url), 'utf8');
  assert.ok(/recallTerminalSize\(sizeGroup\)/.test(view) && /rememberTerminalSize\(sizeGroup,/.test(view), 'TerminalView.tsx recuerda y toma el tamano');
  assert.ok(/sizeGroup="agent"/.test(app), 'App.tsx: las terminales de los agentes comparten grupo');
}

console.log('Capacidades de voz nativa, versiones, secuencias de PTY, liberación por socket, dictado al cuadro, gesto de Espacio, dictado apagado, dictado con el micrófono abierto (texto a medias, caja larga, tamaño sin panel), la voz de Antigravity mirando la pantalla (un permiso abierto no se contesta nunca) y la charla de Codex por su panel y su titulo (colgar no abre otra): todo bien.');
