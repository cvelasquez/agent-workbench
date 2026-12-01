import assert from 'node:assert/strict';
import { parseAgentCapabilities, parseServerMessage } from '@agent-workbench/shared';
import { NativeVoiceController } from '../src/native-voice.ts';
import { createPtyScreen } from '../src/pty-screen.ts';
import {
  DICTATION_TIMING,
  HOLD_TIMING,
  boxText,
  cancelHeld,
  dictationBusy,
  holdState,
  spacesBeforeCursor,
  takeDictation,
  takeHeldDictation,
  undoHold,
  watchHold,
} from '../src/voice-dictation.ts';
import * as offScreens from './fixtures/voice-off-screens.mjs';
import * as screens from './fixtures/voice-screens.mjs';
import { voiceSetupFor } from '../../web/src/agent-ui.ts';
import {
  HOLD_TO_TALK_MS,
  SpaceHoldGesture,
  actionSlots,
  composerButtons,
  dictationInsertion,
  isHoldControl,
  spaceHoldMode,
  typedSpaceRange,
  voiceNoticeMs,
} from '../../web/src/composer-voice.ts';
import {
  CLAUDE_CODE_NATIVE_VOICE,
  CLAUDE_CODE_VOICE_DICTATION,
  CLAUDE_CODE_VOICE_STARTUP_DIALOG,
  claudeCapabilitiesForVersion,
  supportsClaudeNativeVoiceVersion,
} from '../src/agents/claude-code/index.ts';
import {
  ANTIGRAVITY_NATIVE_VOICE,
  ANTIGRAVITY_VOICE_DICTATION,
  antigravityCapabilitiesForVersion,
  supportsNativeVoiceVersion,
} from '../src/agents/antigravity/index.ts';
import {
  CODEX_NATIVE_VOICE,
  codexCapabilitiesForVersion,
  supportsCodexNativeVoiceVersion,
} from '../src/agents/codex/index.ts';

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
const controller = new NativeVoiceController({
  capabilityOf: (terminalId) => capabilities.get(terminalId) ?? null,
  isAlive: (terminalId) => alive.has(terminalId),
  write: (terminalId, data) => { writes.push([terminalId, data]); return alive.has(terminalId); },
  repeatEvery: (callback, ms) => { repeated = callback; intervalMs = ms; return 'timer'; },
  stopRepeating: (timer) => { assert.equal(timer, 'timer'); timerStopped = true; },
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
assert.equal(await controller.start('agy', socketA, 'dictation'), true);
assert.deepEqual(writes.splice(0), [['agy', '/voice dictate\r']]);
assert.equal(controller.stop('agy', socketA, 'dictation'), true);
assert.deepEqual(writes.splice(0), [['agy', '\r']]);
assert.equal(await controller.start('agy', socketA, 'dictation'), true);
assert.equal(controller.stop('agy', socketA, 'dictation', true), true);
assert.deepEqual(writes.splice(0), [['agy', '/voice dictate\r'], ['agy', '\u001b']]);
assert.equal(await controller.start('agy', socketA, 'live'), true);
assert.deepEqual(writes.splice(0), [['agy', '/voice live\r']]);
controller.releaseSocket(socketA);
assert.deepEqual(writes.splice(0), [['agy', '/voice stop\r']]);

assert.equal(await controller.start('codex', socketA, 'live'), true);
assert.deepEqual(writes.splice(0), [['codex', '\u001b[19~']]);
assert.equal(await controller.start('codex', socketB, 'live'), false);
assert.equal(controller.stop('codex', socketA, 'live'), true);
assert.deepEqual(writes.splice(0), [['codex', '\u001b[19~']]);
assert.equal(await controller.start('codex', socketA, 'live'), true);
controller.releaseTerminal('codex');
assert.deepEqual(writes.splice(0), [['codex', '\u001b[19~'], ['codex', '\u001b[19~']]);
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
    capabilityOf: (terminalId) => (terminalId === 'agy' ? antigravity : null),
    isAlive: () => true,
    write: (terminalId, data) => { stopWrites.push([terminalId, data]); return true; },
  });
  const owner = {};
  assert.equal(stopController.stopRecording('agy', owner, 'dictation'), 'none', 'sin sesion no hay nada que recoger');
  assert.equal(await stopController.start('agy', owner, 'dictation'), true);
  assert.equal(stopController.stopRecording('agy', {}, 'dictation'), 'none', 'otro socket no detiene la grabacion');
  assert.equal(stopController.stopRecording('agy', owner, 'live'), 'none', 'ni con otro modo');
  assert.equal(stopController.stopRecording('agy', owner, 'dictation'), 'recorded', 'grabando: hay un dictado que recoger');
  assert.equal(stopController.isActive('agy'), false);
  assert.equal(await stopController.start('agy', owner, 'dictation'), true);
  assert.equal(stopController.stopRecording('agy', owner, 'dictation', true), 'cancelled', 'cancelado: no hay nada que recoger');
  assert.equal(stopController.stop('agy', owner, 'dictation'), false, 'stop sigue diciendo si habia algo');

  let openGate;
  const gate = new Promise((resolve) => { openGate = resolve; });
  const waiting = stopController.start('agy', owner, 'dictation', () => gate);
  assert.equal(stopController.stopRecording('agy', owner, 'dictation'), 'pending', 'sin haber empezado a grabar no hay dictado');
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
  assert.deepEqual(await gone.snapshot(), { clean: [], cursor: null }, 'soltada: ni lineas ni cursor');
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
  // Antigravity y Codex no mantienen una tecla: como siempre.
  log.length = 0;
  voice = build();
  await voice.start('agy', owner, 'dictation');
  assert.equal(voice.held('agy', owner, 'dictation'), null);
  voice.stopRecording('agy', owner, 'dictation', true);
  assert.deepEqual([log, cancelled], [[['agy', '/voice dictate\r'], ['agy', '\x1b']], []]);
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

console.log('Capacidades de voz nativa, versiones, secuencias de PTY, liberación por socket, dictado al cuadro, gesto de Espacio y dictado apagado: todo bien.');
