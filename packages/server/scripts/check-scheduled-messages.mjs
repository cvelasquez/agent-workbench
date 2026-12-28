/**
 * Chequeo de los mensajes programados (hito 51, §6.39).
 *
 *   npx tsx scripts/check-scheduled-messages.mjs
 *
 * Lo que se rompe en silencio, y solo se nota a la hora en que no llega nada:
 *
 *  - **Mandarlo dos veces.** Dos instancias comparten la carpeta (§14.8), y una
 *    que se cierra a mitad del envio no sabe si llego: el reclamo exclusivo y
 *    su paso (`reserved`, `writing`) lo impiden. Nunca se reintenta solo.
 *  - **Abrir una pestana cuya conversacion tiene otro proceso**: serian dos
 *    escribiendo el mismo historial.
 *  - **Mandarlo dos dias tarde** porque la app estaba cerrada: pasada la hora de
 *    margen no se manda solo.
 *  - **Escribirle al agente a mitad de un turno**: con el agente trabajando o
 *    esperando una respuesta, espera.
 *  - **Perder lo programado**: el archivo relee antes de cada cambio, y lo de la
 *    otra instancia no se pisa.
 *
 * Y desde el hito 52, con las CLIs que no avisan cuando estan listas
 * (`delivery.ts`): **escribir sin la pantalla lista**, **dar por enviado lo que
 * no aparecio** en la conversacion, **escribirle a Codex con el turno abierto** y
 * **abrir una pestana dormida sin esperar a la otra instancia**.
 *
 * Y desde el 27-12-2026, con la pestana cerrada manteniendo el envio: **perderlo**
 * al reiniciar o al cerrar, **abrir dos pestanas** de la misma conversacion, y **que
 * falle sin que nadie lo vea**.
 *
 * No lanza ninguna CLI, no carga node-pty y no lee la configuracion real: la
 * carpeta es una temporal propia, y el reloj, las pestanas y la entrega son de
 * mentira.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const dir = await mkdtemp(path.join(os.tmpdir(), 'aw-check-scheduled-'));
process.env['APPDATA'] = dir;
process.env['XDG_CONFIG_HOME'] = dir;

const shared = await import('@agent-workbench/shared');
const {
  MAX_SCHEDULED_MESSAGES,
  MAX_SCHEDULED_TEXT_CHARS,
  MAX_SCHEDULE_AHEAD_MS,
  SCHEDULE_LATE_LIMIT_MS,
  parseAppSettingsChange,
  parseAppSettingsStatus,
  parseClientMessage,
  parseScheduledMessage,
  parseServerMessage,
  scheduleTimeProblem,
} = shared;
const { ScheduledMessageStore, isScheduledMessageId, parseScheduledState } = await import('../src/scheduled-messages/store.ts');
const { MessageScheduler, SCHEDULED_COOLDOWN_MS, scheduleCreateRefusal, scheduledFailureFor } = await import('../src/scheduled-messages/scheduler.ts');
const { MAX_SUBMIT_CHARS } = await import('../src/pty-input.ts');
const { setLocale } = await import('../../web/src/i18n/index.ts');
const ui = await import('../../web/src/scheduled-ui.ts');
const { formatDayTime } = await import('../../web/src/i18n/format.ts');
await setLocale('es');

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FALLO'} ${label}${extra ? ' - ' + extra : ''}`);
  if (!ok) failures++;
};
const json = (value) => JSON.stringify(value);

/**
 * Espera por condicion, con plazo: nunca un sleep fijo. Entre dos miradas, 5 ms
 * y no un `setImmediate`: una condicion que lee el reclamo lo tenia abierto casi
 * sin pausa, y en Windows el `rename` del programador chocaba con esa lectura
 * (`EPERM`). Asi fallaban 4.20 y 4.21, una de cada diez veces (20-11-2026).
 */
async function waitFor(condition, ms = 3000) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await condition()) return true;
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const HOUR = 60 * 60 * 1000;
const T0 = Date.UTC(2026, 9, 28, 13, 0, 0);
const CLAUDE = { agent: 'claude-code', sessionId: 'a1b2c3d4-0000-4000-8000-000000000001' };
const CODEX = { agent: 'codex', sessionId: '0199aaaa-0000-7000-8000-000000000002' };

// --- 1. Lo compartido -------------------------------------------------------
{
  check('1.1 el tope del texto es el de un envio del cuadro', MAX_SCHEDULED_TEXT_CHARS === MAX_SUBMIT_CHARS);
  check('1.2 una hora pasada o la de ahora no se acepta',
    scheduleTimeProblem(T0 - 1, T0) === 'past' && scheduleTimeProblem(T0, T0) === 'past' && scheduleTimeProblem(Number.NaN, T0) === 'past');
  check('1.3 mas lejos que el tope, no; justo en el tope, si',
    scheduleTimeProblem(T0 + MAX_SCHEDULE_AHEAD_MS + 1, T0) === 'too-far' && scheduleTimeProblem(T0 + MAX_SCHEDULE_AHEAD_MS, T0) === null);
  const wire = {
    id: '11111111-1111-4111-8111-111111111111', agent: 'claude-code', sessionId: CLAUDE.sessionId, terminalId: 't1',
    text: 'revisa los PR', sendAt: T0 + HOUR, createdAt: T0, state: 'scheduled', note: null,
  };
  check('1.4 un mensaje programado se lee', json(parseScheduledMessage(wire)) === json(wire));
  check('1.5 sin pestana (null) se lee; con un estado que no se conoce, no',
    parseScheduledMessage({ ...wire, terminalId: null })?.terminalId === null &&
      parseScheduledMessage({ ...wire, state: 'otro' }) === null &&
      parseScheduledMessage({ ...wire, agent: 'otra-cli' }) === null);
  check('1.6 la nota es un texto del servidor; una que no lo es invalida el mensaje',
    parseScheduledMessage({ ...wire, state: 'waiting', note: { key: 'scheduledWaitBusy' } })?.note?.key === 'scheduledWaitBusy' &&
      parseScheduledMessage({ ...wire, note: 'texto suelto' }) === null);

  const create = parseClientMessage(json({ type: 'schedule.create', requestId: 'r1', terminalId: 't1', text: 'hola', sendAt: T0 }));
  check('1.7 schedule.create se lee con su pedido, su pestana, su texto y su hora',
    create?.type === 'schedule.create' && create.requestId === 'r1' && create.terminalId === 't1' && create.sendAt === T0);
  check('1.8 sin hora, sin pedido o con la hora como texto, no',
    parseClientMessage(json({ type: 'schedule.create', requestId: 'r1', terminalId: 't1', text: 'hola' })) === null &&
      parseClientMessage(json({ type: 'schedule.create', terminalId: 't1', text: 'hola', sendAt: T0 })) === null &&
      parseClientMessage(json({ type: 'schedule.create', requestId: 'r1', terminalId: 't1', text: 'hola', sendAt: '13:00' })) === null);
  check('1.9 cancelar y mandar ya nombran el mensaje por su id',
    parseClientMessage(json({ type: 'schedule.cancel', id: 'x' }))?.type === 'schedule.cancel' &&
      parseClientMessage(json({ type: 'schedule.sendNow', id: 'x' }))?.type === 'schedule.sendNow' &&
      parseClientMessage(json({ type: 'schedule.cancel' })) === null);
  const list = parseServerMessage(json({ type: 'schedule.list', messages: [wire, { ...wire, state: 'otro' }] }));
  check('1.10 la lista descarta el mal formado y se queda con los demas', list?.type === 'schedule.list' && list.messages.length === 1);
  check('1.11 schedule.created se lee',
    parseServerMessage(json({ type: 'schedule.created', requestId: 'r1', id: 'x' }))?.type === 'schedule.created');
  check('1.12 schedule-failed es un codigo de error, no cae a internal',
    parseServerMessage(json({ type: 'error', code: 'schedule-failed', text: { key: 'scheduleOff' } }))?.code === 'schedule-failed');
  check('1.13 el texto que vuelve al cuadro trae su motivo `unscheduled`',
    parseServerMessage(json({ type: 'composer.prefill', terminalId: 't1', text: 'hola', reason: 'unscheduled' }))?.reason === 'unscheduled');
  const status = { consoleShell: 'auto', consoleShells: [], shellName: null, disabledAgents: [], disabledAtStart: [] };
  check('1.14 Ajustes de un servidor anterior: apagado; del nuevo, lo que dice',
    parseAppSettingsStatus(status)?.scheduledMessages === false &&
      parseAppSettingsStatus({ ...status, scheduledMessages: true })?.scheduledMessages === true);
  check('1.15 encender o apagar se pide solo; un valor que no es si o no, no',
    json(parseAppSettingsChange({ scheduledMessages: true })) === json({ scheduledMessages: true }) &&
      parseAppSettingsChange({ scheduledMessages: 'si' }) === null &&
      parseAppSettingsChange({}) === null);
}

// --- 2. El archivo ----------------------------------------------------------
const id = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const message = (n, owner = CLAUDE, sendAt = T0 + HOUR) => ({
  id: id(n), agent: owner.agent, sessionId: owner.sessionId, text: `mensaje ${n}`, sendAt, createdAt: T0,
});
{
  const statePath = path.join(dir, 's2', 'scheduled-messages.json');
  const claimsDir = path.join(dir, 's2', 'claims');
  const a = new ScheduledMessageStore({ statePath, claimsDir, pid: 1001, isAlive: (pid) => pid === 1001 || pid === 1002 });
  const b = new ScheduledMessageStore({ statePath, claimsDir, pid: 1002, isAlive: (pid) => pid === 1001 || pid === 1002 });
  await a.load();
  await b.load();
  check('2.1 sin archivo, ninguno', a.size === 0);
  await a.add(message(1));
  // B no releyo: igual, agregar relee el archivo y no se lleva el de A.
  await b.add(message(2, CODEX));
  await a.refresh();
  check('2.2 dos instancias agregan sin pisarse', a.size === 2 && b.size === 2, json(a.list().map((m) => m.id)));
  const disk = JSON.parse(await readFile(statePath, 'utf8'));
  check('2.3 en disco, la version y los dos', disk.version === 1 && disk.messages.length === 2);
  await a.update(id(1), { failure: { key: 'scheduledMissed' } });
  check('2.4 la falla se guarda', b.get(id(1)) === null || (await b.refresh(), b.get(id(1))?.failure?.key === 'scheduledMissed'));
  await a.update(id(1), { failure: null, sendAt: T0 + 2 * HOUR });
  check('2.5 y se borra con una hora nueva', a.get(id(1))?.failure === undefined && a.get(id(1))?.sendAt === T0 + 2 * HOUR);
  const moved = await a.move(CLAUDE, { agent: 'claude-code', sessionId: 'b1b2c3d4-0000-4000-8000-000000000009' });
  check('2.6 con /clear se muda con la pestana', moved === 1 && a.get(id(1))?.sessionId === 'b1b2c3d4-0000-4000-8000-000000000009');
  check('2.7 pero no a otra CLI', (await a.move(CODEX, CLAUDE)) === 0);
  const removed = await a.removeOwner(CODEX);
  check('2.8 cerrar la pestana saca los de su conversacion', removed.length === 1 && a.size === 1);
  await a.add(message(3));
  const dropped = await a.retainOnly([{ agent: 'claude-code', sessionId: 'b1b2c3d4-0000-4000-8000-000000000009' }]);
  check('2.9 al arrancar quedan solo los de pestanas del archivo', dropped === 1 && a.size === 1);
  check('2.10 remove devuelve el que saco, y null si ya no estaba',
    (await a.remove(id(1)))?.id === id(1) && (await a.remove(id(1))) === null);

  check('2.11 otra version del archivo se lee vacia', parseScheduledState(json({ version: 2, messages: [message(4)] })).length === 0);
  const tricky = parseScheduledState(json({
    version: 1,
    messages: [
      message(5), message(5), { ...message(6), id: '../../.credentials' }, { ...message(7), text: '' },
      { ...message(8), failure: { raro: true } }, { ...message(9), agent: 'otra' },
    ],
  }));
  check('2.12 se descartan el repetido, el id que no es uuid, el texto vacio y la CLI desconocida',
    json(tricky.map((m) => m.id)) === json([id(5), id(8)]), json(tricky.map((m) => m.id)));
  check('2.13 una falla que no se entiende queda como "no se sabe si llego": no se manda sola',
    tricky[1]?.failure?.key === 'scheduledUncertain');
  check('2.14 la forma del id', isScheduledMessageId(id(1)) && !isScheduledMessageId('x') && !isScheduledMessageId('../a'));

  // Los reclamos.
  check('2.15 A reclama: es suyo', (await a.claim(id(20))) === 'mine');
  check('2.16 B no puede: lo tiene otra instancia viva', (await b.claim(id(20))) === 'other');
  check('2.17 A lo vuelve a pedir: sigue siendo suyo', (await a.claim(id(20))) === 'mine');
  await a.setPhase(id(20), 'writing');
  const seen = await b.claimOf(id(20));
  check('2.18 B lo ve escribiendose, de un proceso vivo', seen?.phase === 'writing' && seen.alive && !seen.mine);
  await b.release(id(20));
  check('2.19 soltar el de otro no hace nada', (await b.claimOf(id(20))) !== null);
  await a.release(id(20));
  check('2.20 soltar el propio lo borra', (await a.claimOf(id(20))) === null);

  // Una instancia que se murio: B la ve muerta.
  const bAfter = new ScheduledMessageStore({ statePath, claimsDir, pid: 1002, isAlive: (pid) => pid === 1002 });
  await a.claim(id(21));
  check('2.21 reservado por un proceso muerto: se toma', (await bAfter.claim(id(21))) === 'mine');
  await a.claim(id(22));
  await a.setPhase(id(22), 'writing');
  check('2.22 escribiendose cuando se murio: no se toma nunca', (await bAfter.claim(id(22))) === 'orphan-writing');
  await bAfter.discardOrphan(id(22));
  check('2.23 y se borra una vez declarado', (await bAfter.claimOf(id(22))) === null);
  await a.claim(id(23));
  await a.claim(id(24));
  await a.setPhase(id(24), 'writing');
  await a.releaseReserved();
  check('2.24 al apagarse suelta lo reservado y deja lo que escribia',
    (await a.claimOf(id(23))) === null && (await a.claimOf(id(24)))?.phase === 'writing');
  check('2.25 la lista de reclamos', json((await a.claimedIds()).sort()) === json([id(21), id(24)].sort()), json(await a.claimedIds()));
  await writeFile(path.join(claimsDir, `${id(25)}.json`), '{a medio');
  const half = await a.claimOf(id(25));
  check('2.26 uno a medio escribir se trata como de otra instancia viva', half !== null && half.alive && !half.mine);
}

// --- 3. Lo que no se acepta ------------------------------------------------
{
  const base = {
    enabled: true, owner: CLAUDE, agentLabel: 'Claude Code', capable: true, text: 'revisa los PR', sendAt: T0 + HOUR, now: T0, count: 0,
  };
  const key = (input) => scheduleCreateRefusal({ ...base, ...input })?.key ?? null;
  check('3.1 todo bien: se acepta', key({}) === null);
  check('3.2 apagado en Ajustes', key({ enabled: false }) === 'scheduleOff');
  check('3.3 sin conversacion o sin CLI', key({ owner: null }) === 'scheduleNoConversation' && key({ agentLabel: null }) === 'scheduleNoConversation');
  check('3.4 una CLI que no lo declara', key({ capable: false }) === 'scheduleUnsupported');
  check('3.5 vacio o solo espacios', key({ text: '  \n ' }) === 'scheduleEmpty');
  check('3.6 mas largo que un envio', key({ text: 'x'.repeat(MAX_SCHEDULED_TEXT_CHARS + 1) }) === 'scheduleTooLong');
  check('3.7 una hora pasada o demasiado lejos',
    key({ sendAt: T0 - 1 }) === 'schedulePast' && key({ sendAt: T0 + MAX_SCHEDULE_AHEAD_MS + 1 }) === 'scheduleTooFar');
  check('3.8 lleno', key({ count: MAX_SCHEDULED_MESSAGES }) === 'scheduleTooMany');
  const outcome = (kind) => scheduledFailureFor(kind === 'image-failed' ? { kind, detail: 'x' } : { kind })?.key ?? null;
  check('3.9 llego: nada que anotar', outcome('sent') === null && outcome('nothing') === null);
  check('3.10 nada escrito: la CLI no quedo lista',
    ['no-session', 'no-ready-signal', 'no-images', 'not-ready', 'image-failed'].every((kind) => outcome(kind) === 'scheduledCliNotReady'));
  check('3.11 cortado a mitad: no se sabe si llego',
    outcome('interrupted') === 'scheduledUncertainWrite' && outcome('refused') === 'scheduledUncertainWrite');
  check('3.12 la pestana ya no esta', outcome('gone') === 'scheduledNoTab' && outcome('no-agent') === 'scheduledNoTab');
}

// --- 4. El reloj -------------------------------------------------------------

/** Un mundo de mentira: el reloj, las pestanas, la CLI y la entrega. */
function world(name, { pid = 2001, alivePids = null } = {}) {
  const statePath = path.join(dir, name, 'scheduled-messages.json');
  const claimsDir = path.join(dir, name, 'claims');
  const isAlive = (p) => (alivePids === null ? true : alivePids.has(p));
  const state = {
    now: T0,
    enabled: true,
    tabs: [],
    activity: new Map(),
    elsewhere: false,
    delivered: [],
    woken: [],
    published: [],
    outcomes: [],
    wakeFails: false,
    holdDelivery: null,
    // Las pestanas que se volvieron a abrir (27-12-2026), por que no se pudo, y una que tarda.
    reopened: [],
    reopenFails: null,
    holdReopen: null,
    capable: true,
  };
  const make = (storePid = pid) => {
    const store = new ScheduledMessageStore({ statePath, claimsDir, pid: storePid, isAlive });
    const scheduler = new MessageScheduler({
      store,
      now: () => state.now,
      enabled: () => state.enabled,
      tabs: () => state.tabs,
      activityOf: (terminalId) => state.activity.get(terminalId) ?? null,
      agentOf: (agent) =>
        agent === 'claude-code' ? { label: 'Claude Code', scheduledSend: state.capable } : { label: 'Codex', scheduledSend: false },
      isOpenElsewhere: async () => state.elsewhere,
      reopen: async (closed) => {
        state.reopened.push(closed);
        if (state.holdReopen !== null) await state.holdReopen;
        return reopenIn(state, closed);
      },
      wake: async (terminalId) => {
        state.woken.push(terminalId);
        if (state.wakeFails) throw new Error('no arranco');
        const tab = state.tabs.find((entry) => entry.terminalId === terminalId);
        if (tab === undefined) return false;
        tab.alive = true;
        return true;
      },
      deliver: async (terminalId, text) => {
        state.delivered.push({ terminalId, text, by: storePid });
        if (state.holdDelivery !== null) return state.holdDelivery;
        return state.outcomes.shift() ?? { kind: 'sent' };
      },
      onChange: (list) => state.published.push(list),
      setTimer: () => () => undefined,
    });
    return { store, scheduler };
  };
  return { state, make };
}

/** Como `TerminalRegistry.reopen`: la que ya esta, o una nueva dormida. */
function reopenIn(state, { agent, sessionId }) {
  if (state.reopenFails !== null) return { kind: 'failed', note: state.reopenFails };
  if (state.tabs.some((entry) => entry.agent === agent && entry.sessionId === sessionId)) return { kind: 'present' };
  const terminalId = `r${state.reopened.length}`;
  state.tabs.push({ terminalId, agent, sessionId, alive: false });
  return { kind: 'opened', terminalId };
}

/** Una vuelta entera, y la espera a que lo que arranco termine. */
async function pass(scheduler) {
  await waitFor(() => !scheduler.ticking);
  await scheduler.tick();
  await waitFor(() => !scheduler.ticking && scheduler.inFlight.size === 0);
}

const stateOf = (scheduler, messageId) => scheduler.snapshot().find((entry) => entry.id === messageId);

{
  const { state, make } = world('w1');
  const { store, scheduler } = make();
  await store.load();
  state.tabs = [{ terminalId: 't1', agent: 'claude-code', sessionId: CLAUDE.sessionId, alive: true }];
  state.activity.set('t1', 'idle');
  scheduler.start();
  const created = await scheduler.create(CLAUDE, 'claude-code', 'revisa los PR', T0 + HOUR);
  await pass(scheduler);
  check('4.1 antes de la hora: programado, y no se manda', stateOf(scheduler, created.id)?.state === 'scheduled' && state.delivered.length === 0);
  check('4.2 la lista lleva la pestana de hoy', stateOf(scheduler, created.id)?.terminalId === 't1');

  state.now = T0 + HOUR + 1000;
  state.activity.set('t1', 'busy');
  await pass(scheduler);
  check('4.3 a la hora, con el agente trabajando: espera, y no se mete en la cola',
    stateOf(scheduler, created.id)?.state === 'waiting' && stateOf(scheduler, created.id)?.note?.key === 'scheduledWaitBusy' &&
      state.delivered.length === 0);
  state.activity.set('t1', 'waiting');
  await pass(scheduler);
  check('4.4 esperando una respuesta del usuario: espera', stateOf(scheduler, created.id)?.note?.key === 'scheduledWaitAnswer' && state.delivered.length === 0);
  // Tres horas trabajando: un mensaje que vencio con la app abierta no se vence.
  state.now = T0 + 4 * HOUR;
  state.activity.set('t1', 'idle');
  await pass(scheduler);
  check('4.5 el agente quedo libre: se manda una vez, a su pestana', json(state.delivered.map((d) => [d.terminalId, d.text])) === json([['t1', 'revisa los PR']]));
  check('4.6 mandado, sale del archivo y suelta su reclamo', store.get(created.id) === null && (await store.claimOf(created.id)) === null);
  await pass(scheduler);
  await pass(scheduler);
  check('4.7 nunca dos veces', state.delivered.length === 1);
  await scheduler.stop();
}

{
  const { state, make } = world('w2');
  const { store, scheduler } = make();
  await store.load();
  state.tabs = [{ terminalId: 't1', agent: 'claude-code', sessionId: CLAUDE.sessionId, alive: false }];
  scheduler.start();
  const created = await scheduler.create(CLAUDE, 'claude-code', 'hola', T0 + 60_000);
  state.now = T0 + 61_000;
  await pass(scheduler);
  check('4.8 dormida: se abre la CLI y se manda', json(state.woken) === json(['t1']) && state.delivered.length === 1 && store.get(created.id) === null);
  await scheduler.stop();
}

{
  const { state, make } = world('w3');
  const { store, scheduler } = make();
  await store.load();
  state.tabs = [{ terminalId: 't1', agent: 'claude-code', sessionId: CLAUDE.sessionId, alive: false }];
  state.elsewhere = true;
  scheduler.start();
  const created = await scheduler.create(CLAUDE, 'claude-code', 'hola', T0 + 60_000);
  state.now = T0 + 61_000;
  await pass(scheduler);
  check('4.9 la conversacion abierta en otro programa: no la abre, espera',
    state.woken.length === 0 && state.delivered.length === 0 && stateOf(scheduler, created.id)?.note?.key === 'scheduledWaitElsewhere');
  state.now = T0 + 60_000 + SCHEDULE_LATE_LIMIT_MS + 1000;
  await pass(scheduler);
  check('4.10 pasada la hora de margen, no se manda, y dice por que',
    store.get(created.id)?.failure?.key === 'scheduledElsewhereTimeout' && state.delivered.length === 0);
  await scheduler.stop();
}

{
  // La app estaba cerrada: el mensaje se ve vencido recien al arrancar.
  const { state, make } = world('w4');
  const first = make();
  await first.store.load();
  const late = await first.store.add(message(40, CLAUDE, T0));
  const near = message(41, CLAUDE, T0 + SCHEDULE_LATE_LIMIT_MS);
  await first.store.add(near);
  state.tabs = [{ terminalId: 't1', agent: 'claude-code', sessionId: CLAUDE.sessionId, alive: true }];
  state.activity.set('t1', 'idle');
  state.now = T0 + SCHEDULE_LATE_LIMIT_MS + 30_000;
  first.scheduler.start();
  await pass(first.scheduler);
  check('4.11 visto vencido mas de una hora despues: no se manda solo',
    first.store.get(id(40))?.failure?.key === 'scheduledMissed' && !state.delivered.some((d) => d.text === 'mensaje 40'));
  check('4.12 el que vencio hace medio minuto, si', state.delivered.some((d) => d.text === 'mensaje 41'));
  void late;
  // Mandarlo ya: borra la falla y sale con las reglas de siempre.
  check('4.13 "Enviar ahora" lo acepta', (await first.scheduler.sendNow(id(40))) === 'ok');
  await pass(first.scheduler);
  check('4.14 recien mandado otro a la misma pestana: espera su turno',
    stateOf(first.scheduler, id(40))?.state === 'waiting' && !state.delivered.some((d) => d.text === 'mensaje 40'));
  state.now += 11_000;
  await pass(first.scheduler);
  check('4.15 pasada la espera, y con el agente libre, lo manda',
    state.delivered.filter((d) => d.text === 'mensaje 40').length === 1 && first.store.get(id(40)) === null);
  await first.scheduler.stop();
}

{
  // En pausa: apagado en Ajustes.
  const { state, make } = world('w5');
  const { store, scheduler } = make();
  await store.load();
  state.tabs = [{ terminalId: 't1', agent: 'claude-code', sessionId: CLAUDE.sessionId, alive: true }];
  state.activity.set('t1', 'idle');
  state.enabled = false;
  scheduler.start();
  await store.add(message(50, CLAUDE, T0 + 60_000));
  state.now = T0 + 120_000;
  await pass(scheduler);
  check('4.16 apagado: en pausa, y no se manda', stateOf(scheduler, id(50))?.state === 'paused' && state.delivered.length === 0);
  check('4.17 "Enviar ahora" con el ajuste apagado no se acepta', (await scheduler.sendNow(id(50))) === 'off');
  state.now = T0 + 60_000 + SCHEDULE_LATE_LIMIT_MS + 1000;
  state.enabled = true;
  await pass(scheduler);
  check('4.17b encendido mas de una hora despues de su hora: no se manda solo',
    store.get(id(50))?.failure?.key === 'scheduledMissed' && state.delivered.length === 0);
  await scheduler.stop();
}

{
  // Dos instancias: la pestana abierta en A, dormida en B.
  const { state, make } = world('w6');
  const tabsA = [{ terminalId: 'a1', agent: 'claude-code', sessionId: CLAUDE.sessionId, alive: true }];
  const tabsB = [{ terminalId: 'b1', agent: 'claude-code', sessionId: CLAUDE.sessionId, alive: false }];
  const a = make(3001);
  const b = make(3002);
  await a.store.load();
  await b.store.load();
  state.tabs = tabsA;
  a.scheduler.start();
  state.tabs = tabsB;
  b.scheduler.start();
  await a.store.add(message(60, CLAUDE, T0 + 60_000));
  state.now = T0 + 61_000;
  // A con el agente trabajando: lo reserva y espera.
  state.tabs = tabsA;
  state.activity.set('a1', 'busy');
  await pass(a.scheduler);
  // B la tiene dormida, y en su mundo nadie mas tiene la conversacion (Claude Code lo diria; aca, el reclamo).
  state.tabs = tabsB;
  await pass(b.scheduler);
  check('4.18 B no la abre: A la reservo', state.woken.length === 0 && stateOf(b.scheduler, id(60))?.note?.key === 'scheduledWaitOtherInstance');
  state.tabs = tabsA;
  state.activity.set('a1', 'idle');
  await pass(a.scheduler);
  state.tabs = tabsB;
  await pass(b.scheduler);
  check('4.19 lo manda A, una sola vez, y B no hace nada',
    json(state.delivered.map((d) => d.by)) === json([3001]) && state.woken.length === 0 && b.store.get(id(60)) === null);
  await a.scheduler.stop();
  await b.scheduler.stop();
}

{
  // Una instancia que se cierra a mitad del envio.
  const alivePids = new Set([4001, 4002]);
  const { state, make } = world('w7', { alivePids });
  const a = make(4001);
  await a.store.load();
  state.tabs = [{ terminalId: 't1', agent: 'claude-code', sessionId: CLAUDE.sessionId, alive: true }];
  state.activity.set('t1', 'idle');
  a.scheduler.start();
  await a.store.add(message(70, CLAUDE, T0 + 60_000));
  state.now = T0 + 61_000;
  // La entrega no termina: la instancia "muere" escribiendo.
  let release;
  state.holdDelivery = new Promise((resolve) => {
    release = resolve;
  });
  await waitFor(() => !a.scheduler.ticking);
  await a.scheduler.tick();
  // Mirar el reclamo mientras espera lo tiene abierto, y en Windows choca con el `rename` que lo pasa a `writing`: con
  // la PC ocupada chocaban los tres reintentos, y quedaba para la vuelta siguiente. Se mira recien cuando ya lo manda.
  await waitFor(() => state.delivered.length === 1);
  check('4.20 escribiendo, el reclamo dice `writing`', (await a.store.claimOf(id(70)))?.phase === 'writing');
  alivePids.delete(4001);
  state.holdDelivery = null;
  const c = make(4002);
  await c.store.load();
  c.scheduler.start();
  await pass(c.scheduler);
  check('4.21 la otra instancia no lo reintenta: "no se sabe si llego"',
    c.store.get(id(70))?.failure?.key === 'scheduledUncertain' && state.delivered.length === 1, json(state.delivered));
  release({ kind: 'sent' });
  await a.scheduler.stop();
  await c.scheduler.stop();
}

{
  // No se pudo anotar que se escribe (en Windows, un `EPERM` al reemplazar el
  // reclamo mientras otro lo lee): a la CLI todavia no se le escribio nada, asi
  // que no queda fallido y se vuelve a intentar.
  const { state, make } = world('w7b');
  const a = make(4101);
  await a.store.load();
  state.tabs = [{ terminalId: 't1', agent: 'claude-code', sessionId: CLAUDE.sessionId, alive: true }];
  state.activity.set('t1', 'idle');
  a.scheduler.start();
  await a.store.add(message(71, CLAUDE, T0 + 60_000));
  state.now = T0 + 61_000;
  const setPhase = a.store.setPhase.bind(a.store);
  let refused = 0;
  a.store.setPhase = async (messageId, phase) => {
    if (phase === 'writing' && refused === 0) {
      refused += 1;
      throw Object.assign(new Error("EPERM: operation not permitted, rename 'reclamo.tmp'"), { code: 'EPERM' });
    }
    return setPhase(messageId, phase);
  };
  await pass(a.scheduler);
  check('4.21b no se pudo anotar que se escribe: no se manda, no queda fallido y suelta el reclamo',
    refused === 1 && state.delivered.length === 0 && a.store.get(id(71)) !== null && a.store.get(id(71))?.failure === undefined &&
      (await a.store.claimOf(id(71))) === null,
    json({ refused, delivered: state.delivered, failure: a.store.get(id(71))?.failure }));
  await pass(a.scheduler);
  check('4.21c dentro de la espera de la pestana no se reintenta', state.delivered.length === 0, json(state.delivered));
  state.now += SCHEDULED_COOLDOWN_MS;
  await pass(a.scheduler);
  check('4.21d pasada la espera, lo manda, una sola vez, y sale del archivo',
    json(state.delivered.map((d) => d.text)) === json(['mensaje 71']) && a.store.get(id(71)) === null, json(state.delivered));
  await a.scheduler.stop();
}

{
  // Una instancia que se cierra con algo reservado, sin haber escrito nada.
  const alivePids = new Set([5001, 5002]);
  const { state, make } = world('w8', { alivePids });
  const a = make(5001);
  await a.store.load();
  state.tabs = [{ terminalId: 't1', agent: 'claude-code', sessionId: CLAUDE.sessionId, alive: true }];
  state.activity.set('t1', 'busy');
  a.scheduler.start();
  await a.store.add(message(80, CLAUDE, T0 + 60_000));
  state.now = T0 + 61_000;
  await pass(a.scheduler);
  check('4.22 trabajando: reservado', (await a.store.claimOf(id(80)))?.phase === 'reserved');
  alivePids.delete(5001);
  const c = make(5002);
  await c.store.load();
  c.scheduler.start();
  state.activity.set('t1', 'idle');
  await pass(c.scheduler);
  check('4.23 la otra lo toma y lo manda: el muerto no habia escrito nada',
    json(state.delivered.map((d) => d.by)) === json([5002]) && c.store.get(id(80)) === null);
  await a.scheduler.stop();
  await c.scheduler.stop();
}

{
  // Lo que sale mal al mandarlo, y lo que pasa con la pestana.
  const { state, make } = world('w9');
  const { store, scheduler } = make();
  await store.load();
  state.tabs = [
    { terminalId: 't1', agent: 'claude-code', sessionId: CLAUDE.sessionId, alive: true },
    { terminalId: 't2', agent: 'codex', sessionId: CODEX.sessionId, alive: true },
  ];
  state.activity.set('t1', 'idle');
  state.activity.set('t2', 'idle');
  scheduler.start();
  state.outcomes = [{ kind: 'interrupted' }, { kind: 'not-ready' }];
  await store.add(message(90, CLAUDE, T0 + 1000));
  await store.add(message(91, CLAUDE, T0 + 2000));
  await store.add(message(92, CODEX, T0 + 3000));
  state.now = T0 + 10_000;
  await pass(scheduler);
  check('4.24 cortado a mitad: "no se sabe si llego", sin reintentar', store.get(id(90))?.failure?.key === 'scheduledUncertainWrite');
  check('4.25 dos que vencen juntos en la misma pestana: el segundo espera',
    state.delivered.length === 1 && stateOf(scheduler, id(91))?.state === 'waiting', json(state.delivered));
  check('4.26 una CLI que no lo declara: no se manda', store.get(id(92))?.failure?.key === 'scheduleUnsupported' &&
    !state.delivered.some((d) => d.text === 'mensaje 92'));
  state.now = T0 + 25_000;
  await pass(scheduler);
  check('4.27 la CLI no quedo lista: no se envio, y lo dice', store.get(id(91))?.failure?.key === 'scheduledCliNotReady');
  await pass(scheduler);
  check('4.27b los que fallaron no se reintentan solos', state.delivered.length === 2);

  state.tabs[0].alive = false;
  state.wakeFails = true;
  await store.add(message(93, CLAUDE, T0 + 40_000));
  state.now = T0 + 41_000;
  await pass(scheduler);
  check('4.28 la CLI no se pudo abrir', store.get(id(93))?.failure?.key === 'scheduledCliOpenFailed');

  await store.add(message(94, { agent: 'claude-code', sessionId: 'c1b2c3d4-0000-4000-8000-00000000000c' }, T0 + 42_000));
  state.now = T0 + 43_000;
  await pass(scheduler);
  check('4.29 sin pestana con esa conversacion: espera', stateOf(scheduler, id(94))?.note?.key === 'scheduledWaitNoTab');
  state.now = T0 + 42_000 + SCHEDULE_LATE_LIMIT_MS + 1000;
  await pass(scheduler);
  check('4.30 y pasada la hora de margen, no se envio', store.get(id(94))?.failure?.key === 'scheduledNoTab');

  await store.add(message(95, CLAUDE, T0 + 20 * HOUR));
  const cancelled = await scheduler.cancel(id(95));
  check('4.31 cancelar lo saca y devuelve su texto', cancelled.kind === 'removed' && cancelled.message.text === 'mensaje 95' && store.get(id(95)) === null);
  check('4.32 cancelar uno que ya no esta', (await scheduler.cancel(id(95))).kind === 'gone');
  await store.add(message(96, CLAUDE, T0 + 20 * HOUR));
  await scheduler.dropOwner(CLAUDE);
  check('4.33 cerrar la pestana cancela lo de su conversacion', store.list().every((m) => m.sessionId !== CLAUDE.sessionId));
  await scheduler.stop();
}

{
  // Cancelar mientras se manda: no.
  const { state, make } = world('w10');
  const { store, scheduler } = make();
  await store.load();
  state.tabs = [{ terminalId: 't1', agent: 'claude-code', sessionId: CLAUDE.sessionId, alive: true }];
  state.activity.set('t1', 'idle');
  scheduler.start();
  await store.add(message(100, CLAUDE, T0 + 1000));
  state.now = T0 + 2000;
  let release;
  state.holdDelivery = new Promise((resolve) => {
    release = resolve;
  });
  await waitFor(() => !scheduler.ticking);
  await scheduler.tick();
  await waitFor(() => scheduler.inFlight.size === 1);
  check('4.34 mandandose: el estado lo dice', stateOf(scheduler, id(100))?.state === 'sending');
  check('4.35 y no se puede cancelar ni mandar otra vez',
    (await scheduler.cancel(id(100))).kind === 'sending' && (await scheduler.sendNow(id(100))) === 'sending');
  release({ kind: 'sent' });
  await waitFor(() => scheduler.inFlight.size === 0);
  check('4.36 termino: salio del archivo', store.get(id(100)) === null && state.delivered.length === 1);
  check('4.37 la lista se publico con cada cambio de estado', state.published.some((list) => list.some((m) => m.id === id(100) && m.state === 'sending')));
  await scheduler.stop();
}

// --- 5. Lo puro de la web ----------------------------------------------------
{
  const local = new Date(2026, 9, 24, 15, 40, 25).getTime();
  const [inHour, tomorrow] = ui.quickSchedules(local);
  check('5.1 "en una hora", al minuto', inHour?.at === new Date(2026, 9, 24, 16, 40, 0).getTime());
  check('5.2 "manana a las 9"', tomorrow?.at === new Date(2026, 9, 25, 9, 0, 0).getTime());
  check('5.3 lo que propone el menu a mano es hoy, a la proxima hora en punto',
    json(ui.customDefaults(local)) === json({ date: '2026-10-24', time: '16:00' }), json(ui.customDefaults(local)));
  check('5.4 dia y hora a mano, en la hora de la ventana', ui.customScheduleAt('2026-10-28', '10:00') === new Date(2026, 9, 28, 10, 0, 0).getTime());
  check('5.5 un dia que no existe o una hora mal escrita, no',
    ui.customScheduleAt('2026-02-31', '10:00') === null && ui.customScheduleAt('2026-10-28', '25:00') === null &&
      ui.customScheduleAt('28/10/2026', '10:00') === null);
  check('5.6 por que no se puede: invalida, pasada, demasiado lejos',
    ui.scheduleTimeHint(null, local) !== null && ui.scheduleTimeHint(local - 1, local) !== null &&
      ui.scheduleTimeHint(local + MAX_SCHEDULE_AHEAD_MS + 60_000, local) !== null && ui.scheduleTimeHint(local + HOUR, local) === null);
  check('5.7 los topes del selector de dia', json(ui.dateInputBounds(local)) === json({ min: '2026-10-24', max: '2026-11-23' }));
  const wire = (n, extra = {}) => ({
    id: id(n), agent: 'claude-code', sessionId: CLAUDE.sessionId, terminalId: 't1', text: `m${n}`,
    sendAt: local + n * HOUR, createdAt: local, state: 'scheduled', note: null, ...extra,
  });
  check('5.8 programado: la hora y cuanto falta', /3h/.test(ui.scheduledStateText(wire(3), local)), ui.scheduledStateText(wire(3), local));
  check('5.9 esperando y fallado: la nota del servidor',
    ui.scheduledStateText(wire(1, { state: 'waiting', note: { key: 'scheduledWaitBusy' } }), local).includes('agente termine') &&
      ui.scheduledStateText(wire(1, { state: 'failed', note: { key: 'scheduledMissed' } }), local).includes('no estaba abierta'));
  const list = [wire(5), wire(2, { terminalId: 't2' }), wire(1)];
  check('5.10 los de una pestana, en orden de hora', json(ui.scheduledFor(list, 't1').map((m) => m.id)) === json([id(1), id(5)]));
  check('5.11 sin lista (servidor anterior) o sin pestana, ninguno', ui.scheduledFor(null, 't1').length === 0 && ui.scheduledFor(list, null).length === 0);
  check('5.12 la linea de la pestana dice el proximo; uno fallado va primero',
    /^2 mensajes programados/.test(ui.scheduledTabLine([wire(1), wire(5)]) ?? '') &&
      /no se envi/.test(ui.scheduledTabLine([wire(1), wire(5, { state: 'failed' })]) ?? ''), ui.scheduledTabLine([wire(1), wire(5)]));
  check('5.13 cerrar avisa solo si queda algo por mandar, y dice que pasa si se mantiene',
    /Si mantienes el envío, la app la abre sola/.test(ui.scheduledCloseWarning([wire(1)]) ?? '') &&
      ui.scheduledCloseWarning([wire(1, { state: 'failed' })]) === null && ui.scheduledCloseWarning([]) === null);
  check('5.13b con varios dice cuantos faltan y la hora del primero de esos, no la de uno que fallo',
    ui.scheduledCloseWarning([wire(1, { state: 'failed' }), wire(2), wire(3)])?.includes(`2 mensajes programados (el primero, ${formatDayTime(wire(2).sendAt)})`) === true,
    ui.scheduledCloseWarning([wire(1, { state: 'failed' }), wire(2), wire(3)]) ?? '');
  // La hora en espanol de America termina en punto ("05:05 p.m."): al final de una frase quedaban dos.
  check('5.13c la hora no deja dos puntos seguidos', !/\.\./.test(ui.scheduledCloseWarning([wire(1)]) ?? '') && !/\.\./.test(ui.scheduledCloseWarning([wire(1), wire(2)]) ?? ''));
  check('5.13d apagados en Ajustes no promete la hora: a esa hora no sale nada',
    /en pausa/.test(ui.scheduledCloseWarning([wire(1, { state: 'paused' })]) ?? '') && !/la abre sola/.test(ui.scheduledCloseWarning([wire(1, { state: 'paused' })]) ?? ''));
  check('5.13e los que faltan mandar: uno que no se envio ya no cuenta',
    ui.scheduledPending([wire(1), wire(2, { state: 'waiting' }), wire(3, { state: 'failed' }), wire(4, { state: 'paused' })]) === 3 && ui.scheduledPending([]) === 0);
  const closedTab = { cwd: 'D:\\demo\\tienda', label: '' };
  check('5.13f los de la barra: solo los de una pestana cerrada, en orden de hora',
    json(ui.scheduledClosed([wire(5, { terminalId: null, closedTab }), wire(1), wire(3, { terminalId: null }), wire(2, { terminalId: null, closedTab })]).map((m) => m.id)) === json([id(2), id(5)]) &&
      ui.scheduledClosed(null).length === 0);
  check('5.14 mandandose no se toca', !ui.scheduledActionable(wire(1, { state: 'sending' })) && ui.scheduledActionable(wire(1)));
  // Proponia manana a las 9: cambiar solo la hora dejaba el mensaje para el dia siguiente, sin que se viera (27-12-2026).
  const onProposedDay = (time, now) => ui.customScheduleAt(ui.customDefaults(now).date, time);
  check('5.15 cambiar solo la hora lo programa para hoy', onProposedDay('17:23', local) === new Date(2026, 9, 24, 17, 23, 0).getTime());
  check('5.16 una hora que hoy ya paso se dice, y no se va sola a manana',
    ui.scheduleTimeHint(onProposedDay('09:00', local), local) === 'Esa hora ya pasó');
  const night = new Date(2026, 9, 24, 23, 10, 0).getTime();
  check('5.17 pasadas las 23 tambien propone hoy, a una hora que todavia falta',
    json(ui.customDefaults(night)) === json({ date: '2026-10-24', time: '23:59' }) && ui.scheduleTimeHint(onProposedDay('23:59', night), night) === null,
    json(ui.customDefaults(night)));
}

// --- 6. Hito 52: las CLIs sin senal de "lista" --------------------------------
const { deliverScheduled, freenessOf, isUserMessageWith } = await import('../src/scheduled-messages/delivery.ts');
const { RunningInstances } = await import('../src/scheduled-messages/instances.ts');
const { SCHEDULED_OTHER_INSTANCE_GRACE_MS } = await import('../src/scheduled-messages/scheduler.ts');

const userEvent = (text, at = 0) => ({ eventId: `e-${Math.random()}`, role: 'user', at, parts: [{ kind: 'text', text }], model: null, usage: null, effort: null, durationMs: null });

/**
 * Una pestana de mentira para `deliverScheduled`: un reloj que avanza con cada
 * espera, una pantalla que cambia cuando se le dice, un seguidor que devuelve lo
 * que la CLI "escribio" y un envio que anota lo que se escribio.
 */
function deliveryWorld({ hasStatus = true } = {}) {
  const state = {
    now: T0,
    tab: { alive: true, sessionId: CODEX.sessionId, cwd: 'D:\\p', launchedAt: T0 - 10_000 },
    activity: 'idle',
    screens: [],
    screen: ['nada'],
    submitResult: { kind: 'written' },
    written: [],
    // Lo que el seguidor entrega en cada lectura despues de escribir.
    echo: true,
    echoText: null,
    added: [],
    openTurn: false,
    openTool: false,
    activityAfterWrite: null,
    readyAfterWaits: 0,
    waits: 0,
  };
  const follower = {
    label: 'mentira',
    start: async () => undefined,
    poll: async () => {
      const added = state.added;
      state.added = [];
      return { reset: false, added, turns: [], plans: [], parts: [] };
    },
    hasOpenToolCall: () => state.openTool,
    hasOpenTurn: () => state.openTurn,
  };
  const deps = {
    tab: () => state.tab,
    activityOf: () => state.activity,
    screen: () => ({ lines: () => state.screen, dispose: () => undefined }),
    submit: async (_terminalId, text) => {
      state.written.push(text);
      if (state.echo) state.added.push(userEvent(state.echoText ?? text, state.now));
      if (state.activityAfterWrite !== null) state.activity = state.activityAfterWrite;
      return state.submitResult;
    },
    follow: () => follower,
    now: () => state.now,
    wait: async (ms) => {
      state.now += ms;
      state.waits += 1;
      if (state.readyAfterWaits > 0 && state.waits >= state.readyAfterWaits) state.screen = ['listo'];
    },
  };
  const screenSupport = { kind: 'screen', readyScreen: (lines) => lines[0] === 'listo', confirmTimeoutMs: 10_000 };
  const run = (text = 'revisa los PR', extra = {}) =>
    deliverScheduled(deps, { terminalId: 't1', text, support: screenSupport, hasStatus, readyTimeoutMs: 60_000, pollMs: 250, ...extra });
  return { state, deps, run, screenSupport };
}

{
  const w = deliveryWorld();
  w.state.screen = ['listo'];
  const outcome = await w.run();
  check('6.1 libre y la pantalla lista dos veces: lo escribe y lo ve en la conversacion', outcome.kind === 'sent' && json(w.state.written) === json(['revisa los PR']), json(outcome));
}
{
  const w = deliveryWorld();
  w.state.screen = ['arrancando'];
  w.state.readyAfterWaits = 4;
  const outcome = await w.run();
  check('6.2 espera a que la pantalla este lista, y recien ahi escribe', outcome.kind === 'sent' && w.state.waits >= 5, `${w.state.waits} esperas`);
}
{
  const w = deliveryWorld();
  w.state.screen = ['arrancando'];
  const outcome = await w.run();
  check('6.3 la pantalla nunca lista: no escribe nada', outcome.kind === 'not-ready' && w.state.written.length === 0, json(outcome));
}
{
  const w = deliveryWorld();
  w.state.screen = ['listo'];
  w.state.activity = 'busy';
  const outcome = await w.run();
  check('6.4 el agente trabajando todo el plazo: no escribe, y vuelve a intentarlo (busy)', outcome.kind === 'busy' && w.state.written.length === 0, json(outcome));
}
{
  const w = deliveryWorld();
  w.state.screen = ['listo'];
  w.state.echo = false;
  const outcome = await w.run();
  check('6.5 escrito y nunca visto en la conversacion: no se sabe si llego', outcome.kind === 'unconfirmed' && w.state.written.length === 1, json(outcome));
}
{
  const w = deliveryWorld();
  w.state.screen = ['listo'];
  w.state.echo = false;
  w.state.activityAfterWrite = 'busy';
  const outcome = await w.run();
  check('6.6 con estado: pasa a trabajando despues de escribirlo, llego', outcome.kind === 'sent', json(outcome));
}
{
  const w = deliveryWorld();
  w.state.screen = ['listo'];
  w.state.echoText = 'otro mensaje';
  const outcome = await w.run();
  check('6.7 un mensaje del usuario con otro texto no confirma', outcome.kind === 'unconfirmed', json(outcome));
}
{
  // 17-12-2026 (§10.11): Codex en una consola de Windows que pierde los simbolos, y a veces un salto.
  const w = deliveryWorld();
  w.state.screen = ['listo'];
  w.state.echoText = 'sírevisa los PR  los de hoy';
  const outcome = await w.run('sí\n\n“revisa” los PR \u2192 los de hoy\u2026');
  check('6.7 el mismo mensaje sin sus simbolos confirma: llego', outcome.kind === 'sent', json(outcome));
  const other = deliveryWorld();
  other.state.screen = ['listo'];
  other.state.echoText = '\u2192';
  check('6.7 pero uno sin ninguna letra no confirma a cualquiera', (await other.run('\u2026')).kind === 'unconfirmed');
}
{
  const w = deliveryWorld();
  w.state.screen = ['listo'];
  w.state.submitResult = { kind: 'refusal' };
  check('6.8 rechazado por las guardas del cuadro antes de escribir: no lista', (await w.run()).kind === 'not-ready');
  w.state.submitResult = { kind: 'blocked', byDialog: false, waitingNow: true };
  check('6.8 frenado a mitad: pudo quedar en la caja (interrupted)', (await w.run()).kind === 'interrupted');
}
{
  const w = deliveryWorld();
  w.state.screen = ['listo'];
  w.state.tab = { ...w.state.tab, sessionId: 'otra-conversacion' };
  const original = w.deps.tab;
  let calls = 0;
  w.deps.tab = () => {
    calls += 1;
    return calls === 1 ? { ...w.state.tab, sessionId: CODEX.sessionId } : w.state.tab;
  };
  const outcome = await w.run();
  w.deps.tab = original;
  check('6.9 la pestana cambio de conversacion mientras esperaba: no escribe', outcome.kind === 'not-ready' && w.state.written.length === 0, json(outcome));
}
{
  // Codex: sin estado, el turno abierto del historial dice si trabaja.
  const w = deliveryWorld({ hasStatus: false });
  w.state.screen = ['listo'];
  w.state.activity = 'unknown';
  w.state.openTurn = true;
  const busy = await w.run();
  check('6.10 sin estado y con el turno abierto: no escribe (busy)', busy.kind === 'busy' && w.state.written.length === 0, json(busy));
  w.state.openTurn = false;
  w.state.openTool = true;
  check('6.10 una herramienta abierta tambien es ocupado', (await w.run()).kind === 'busy');
  w.state.openTool = false;
  check('6.10 turno cerrado y la caja lista: lo escribe', (await w.run()).kind === 'sent' && w.state.written.length === 1);
  check('6.11 freenessOf: con estado manda la actividad; sin seguidor, no se sabe',
    (await freenessOf(true, 'waiting', null, null)) === 'waiting' && (await freenessOf(true, null, null, null)) === 'unknown' &&
      (await freenessOf(false, null, null, T0)) === 'unknown');
}
{
  // OpenCode: por su API, sin mirar la pantalla.
  const w = deliveryWorld();
  w.state.screen = ['nada'];
  const sent = [];
  let reply = 'sent';
  const api = {
    kind: 'api',
    confirmTimeoutMs: 10_000,
    deliver: async (target, text) => {
      sent.push({ target, text });
      if (reply !== 'not-sent') w.state.added.push(userEvent(text, w.state.now));
      return reply;
    },
  };
  const first = await w.run('por la API', { support: api });
  check('6.12 por la API: no mira la pantalla, manda la conversacion de la pestana y lo ve llegar',
    first.kind === 'sent' && sent.length === 1 && sent[0].target.sessionId === CODEX.sessionId && sent[0].target.cwd === 'D:\\p' && w.state.written.length === 0, json(first));
  reply = 'not-sent';
  check('6.13 la API dice que no lo mando: no lista, sin "no se sabe"', (await w.run('x', { support: api })).kind === 'not-ready');
  reply = 'failed';
  check('6.14 la API fallo pero el mensaje aparecio: llego', (await w.run('y', { support: api })).kind === 'sent');
  const silent = { ...api, deliver: async () => 'failed' };
  check('6.14 la API fallo y no aparecio: no se sabe si llego', (await w.run('z', { support: silent })).kind === 'unconfirmed');
  w.state.activity = 'busy';
  check('6.15 por la API tambien espera a que este libre', (await w.run('w', { support: api })).kind === 'busy');
}
{
  const w = deliveryWorld();
  w.state.tab = null;
  check('6.16 la pestana ya no esta', (await w.run()).kind === 'gone');
  w.state.tab = { alive: false, sessionId: CODEX.sessionId, cwd: 'D:\\p', launchedAt: null };
  check('6.16 sin proceso: no escribe', (await w.run()).kind === 'not-ready' && w.state.written.length === 0);
}
check('6.17 el texto se compara con los espacios juntados, y por su principio si llega recortado',
  isUserMessageWith(userEvent('revisa\n los   PR'), 'revisa los PR') &&
    isUserMessageWith(userEvent(`${'a'.repeat(250)}...`), `${'a'.repeat(300)} fin`) &&
    !isUserMessageWith(userEvent('revisa los PR'), 'otra cosa') &&
    !isUserMessageWith({ ...userEvent('revisa los PR'), role: 'assistant' }, 'revisa los PR'));

// El reloj: el "libre" de freeNow, los resultados nuevos y la otra instancia.
function world52(name) {
  const statePath = path.join(dir, name, 'scheduled-messages.json');
  const claimsDir = path.join(dir, name, 'claims');
  const state = {
    now: T0,
    tabs: [],
    free: 'idle',
    others: false,
    delivered: [],
    woken: [],
    outcomes: [],
    reopened: [],
    reopenFails: null,
  };
  const store = new ScheduledMessageStore({ statePath, claimsDir, pid: 3001, isAlive: () => true });
  const scheduler = new MessageScheduler({
    store,
    now: () => state.now,
    enabled: () => true,
    tabs: () => state.tabs,
    activityOf: () => 'unknown',
    freeNow: async () => state.free,
    othersRunning: async () => state.others,
    tellsOpenElsewhere: (agent) => agent === 'claude-code',
    agentOf: (agent) => ({ label: agent, scheduledSend: true }),
    isOpenElsewhere: async () => false,
    reopen: async (closed) => {
      state.reopened.push(closed);
      return reopenIn(state, closed);
    },
    wake: async (terminalId) => {
      state.woken.push(terminalId);
      const tab = state.tabs.find((entry) => entry.terminalId === terminalId);
      if (tab === undefined) return false;
      tab.alive = true;
      return true;
    },
    deliver: async (terminalId, text) => {
      state.delivered.push({ terminalId, text });
      return state.outcomes.shift() ?? { kind: 'sent' };
    },
    onChange: () => undefined,
    setTimer: () => () => undefined,
  });
  return { state, store, scheduler };
}
{
  const { state, store, scheduler } = world52('w52a');
  await store.load();
  state.tabs = [{ terminalId: 'c1', agent: 'codex', sessionId: CODEX.sessionId, alive: true }];
  state.free = 'busy';
  scheduler.start();
  const created = await scheduler.create(CODEX, 'codex', 'sigue con lo tuyo', T0 + 1000);
  state.now = T0 + 2000;
  await pass(scheduler);
  check('6.20 Codex trabajando (freeNow): espera, sin escribir', stateOf(scheduler, created.id)?.state === 'waiting' && state.delivered.length === 0,
    json(stateOf(scheduler, created.id)));
  state.free = 'idle';
  state.outcomes.push({ kind: 'busy' });
  await pass(scheduler);
  check('6.21 la entrega dijo que siguio trabajando: no es una falla, sigue programado y espera', state.delivered.length === 1 &&
    (await store.load(), store.get(created.id)) !== null && store.get(created.id)?.failure === undefined &&
    stateOf(scheduler, created.id)?.state === 'waiting', json(stateOf(scheduler, created.id)));
  state.now += 11_000;
  state.outcomes.push({ kind: 'unconfirmed' });
  await pass(scheduler);
  await store.refresh();
  check('6.22 escrito y no visto: "no se sabe si llego", y no se reintenta', store.get(created.id)?.failure?.key === 'scheduledUnconfirmed' && state.delivered.length === 2,
    json(store.get(created.id)));
  state.now += 60_000;
  await pass(scheduler);
  check('6.22 ... ni a la vuelta siguiente', state.delivered.length === 2);
  await scheduler.stop();
}
{
  const { state, store, scheduler } = world52('w52b');
  await store.load();
  state.tabs = [{ terminalId: 'p1', agent: 'pi', sessionId: CODEX.sessionId, alive: false }];
  state.others = true;
  scheduler.start();
  const created = await scheduler.create(CODEX, 'pi', 'manana a las 9', T0 + 1000);
  state.now = T0 + 2000;
  await pass(scheduler);
  check('6.23 otra instancia corriendo y una CLI que no dice si otro la tiene: espera, sin abrir la pestana',
    state.woken.length === 0 && stateOf(scheduler, created.id)?.note?.key === 'scheduledWaitGrace', json(stateOf(scheduler, created.id)));
  state.now = T0 + 2000 + SCHEDULED_OTHER_INSTANCE_GRACE_MS - 1000;
  await pass(scheduler);
  check('6.23 todavia dentro del minuto: sigue esperando', state.woken.length === 0);
  state.now = T0 + 2000 + SCHEDULED_OTHER_INSTANCE_GRACE_MS + 100;
  await pass(scheduler);
  check('6.24 pasado el minuto: la abre y lo manda', json(state.woken) === json(['p1']) && state.delivered.length === 1);
  await scheduler.stop();
}
{
  const { state, store, scheduler } = world52('w52c');
  await store.load();
  state.tabs = [{ terminalId: 'k1', agent: 'claude-code', sessionId: CLAUDE.sessionId, alive: false }];
  state.others = true;
  scheduler.start();
  await scheduler.create(CLAUDE, 'claude-code', 'sigue', T0 + 1000);
  state.now = T0 + 2000;
  await pass(scheduler);
  check('6.25 Claude Code dice si otro proceso la tiene: no espera el minuto', json(state.woken) === json(['k1']) && state.delivered.length === 1);
  await scheduler.stop();
}
{
  const { state, store, scheduler } = world52('w52d');
  await store.load();
  state.tabs = [{ terminalId: 'p2', agent: 'pi', sessionId: CODEX.sessionId, alive: false }];
  state.others = false;
  scheduler.start();
  await scheduler.create(CODEX, 'pi', 'sola', T0 + 1000);
  state.now = T0 + 2000;
  await pass(scheduler);
  check('6.26 sin otra instancia, no espera', json(state.woken) === json(['p2']) && state.delivered.length === 1);
  await scheduler.stop();
}
{
  const instancesDir = path.join(dir, 'instances');
  const alive = new Set([4001, 4002]);
  const mine = new RunningInstances(instancesDir, 4001, (p) => alive.has(p));
  const other = new RunningInstances(instancesDir, 4002, (p) => alive.has(p));
  await mine.register();
  check('6.27 sola: no hay otra instancia', (await mine.othersRunning()) === false);
  await other.register();
  check('6.27 con otra viva: la hay', (await mine.othersRunning()) === true && (await other.othersRunning()) === true);
  alive.delete(4002);
  check('6.28 la otra se cerro de golpe: ya no cuenta, y su archivo se borra',
    (await mine.othersRunning()) === false && !(await readFile(path.join(instancesDir, '4002.json'), 'utf8').then(() => true, () => false)));
  await mine.unregister();
  check('6.29 al apagarse se saca', !(await readFile(path.join(instancesDir, '4001.json'), 'utf8').then(() => true, () => false)));
}

// --- 7. La pestana cerrada manteniendo el envio (27-12-2026) -------------------
const KEPT = { cwd: 'D:\\proyecto', label: 'medir la caja' };
const owned = (n, extra = {}) => ({ ...message(n, CLAUDE, T0 + 60_000), ...extra });
/** Lo que hace el socket al cerrar una pestana manteniendo el envio: primero se guarda, despues se va. */
async function closeKeeping(state, scheduler, owner = CLAUDE, tab = KEPT) {
  await scheduler.keepOwner(owner, tab);
  state.tabs = state.tabs.filter((entry) => entry.sessionId !== owner.sessionId);
}

{
  const statePath = path.join(dir, 's7', 'scheduled-messages.json');
  const claimsDir = path.join(dir, 's7', 'claims');
  const store = new ScheduledMessageStore({ statePath, claimsDir, pid: 1001, isAlive: () => true });
  await store.load();
  await store.add(owned(701));
  await store.add(owned(702, { failure: { key: 'scheduledMissed' } }));
  await store.add(message(703, CODEX));
  const removed = await store.keepOwner(CLAUDE, { ...KEPT, review: true });
  check('7.1 mantener: los que faltan mandar quedan con que reabrirla, los que ya habian fallado se van, y los de otra conversacion no se tocan',
    json(removed.map((m) => m.id)) === json([id(702)]) && json(store.get(id(701))?.keep) === json({ ...KEPT, review: true }) &&
      store.get(id(703))?.keep === undefined && store.size === 2, json(store.list()));
  const again = new ScheduledMessageStore({ statePath, claimsDir, pid: 1002, isAlive: () => true });
  await again.load();
  check('7.2 queda en disco, tambien que era de revision', json(again.get(id(701))?.keep) === json({ ...KEPT, review: true }));
  check('7.3 al arrancar no se borra, aunque no tenga pestana; el que no se mantuvo, si',
    (await again.retainOnly([])) === 1 && again.get(id(701)) !== null && again.get(id(703)) === null);
  await again.update(id(701), { failure: { key: 'scheduledMissed' } });
  await again.update(id(701), { failure: null, sendAt: T0 });
  await again.move(CLAUDE, { agent: 'claude-code', sessionId: 'b1b2c3d4-0000-4000-8000-000000000009' });
  check('7.4 una falla, otra hora o cambiar de conversacion no se lo quitan', json(again.get(id(701))?.keep) === json({ ...KEPT, review: true }));
  const odd = parseScheduledState(json({ version: 1, messages: [owned(704, { keep: { cwd: '' } }), owned(705, { keep: 'x' }), owned(706, { keep: KEPT })] }));
  check('7.5 uno que no se entiende no se lleva el mensaje: queda como uno sin pestana',
    json(odd.map((m) => [m.id, m.keep ?? null])) === json([[id(704), null], [id(705), null], [id(706), KEPT]]), json(odd));

  const wire = { ...owned(707), terminalId: null, state: 'scheduled', note: null };
  check('7.6 por la red va el nombre de la cerrada; mal formado, el mensaje se lee igual',
    json(parseScheduledMessage({ ...wire, closedTab: KEPT })?.closedTab) === json(KEPT) &&
      parseScheduledMessage({ ...wire, closedTab: { cwd: 'D:\\x' } })?.id === id(707) &&
      parseScheduledMessage({ ...wire, closedTab: { cwd: 'D:\\x' } })?.closedTab === undefined);
  const close = (extra) => parseClientMessage(json({ type: 'terminal.close', terminalId: 't1', ...extra }));
  check('7.7 cerrar manteniendo se pide aparte: sin pedirlo, o con otro valor, cancela como siempre',
    close({ keepScheduled: true })?.keepScheduled === true && json(close({})) === json({ type: 'terminal.close', terminalId: 't1' }) &&
      close({ keepScheduled: 'si' })?.keepScheduled === undefined && close({ keepScheduled: false })?.keepScheduled === undefined);
}

{
  const { state, make } = world('w70');
  const { store, scheduler } = make();
  await store.load();
  state.tabs = [
    { terminalId: 't1', agent: 'claude-code', sessionId: CLAUDE.sessionId, alive: true },
    { terminalId: 't2', agent: 'claude-code', sessionId: 'otra', alive: true },
  ];
  scheduler.start();
  await store.add(owned(710));
  await pass(scheduler);
  check('7.10 con su pestana abierta, la lista no habla de ninguna cerrada',
    stateOf(scheduler, id(710))?.terminalId === 't1' && stateOf(scheduler, id(710))?.closedTab === undefined);
  await closeKeeping(state, scheduler, CLAUDE, { ...KEPT, review: true });
  await pass(scheduler);
  const closed = stateOf(scheduler, id(710));
  check('7.11 cerrada: sigue programado, dice como se llamaba, y todavia no se abre nada',
    closed?.state === 'scheduled' && closed.terminalId === null && json(closed.closedTab) === json(KEPT) && state.reopened.length === 0, json(closed));
  state.now = T0 + 61_000;
  await pass(scheduler);
  check('7.12 a la hora la abre con lo que se guardo, despierta su CLI y lo manda ahi',
    json(state.reopened) === json([{ agent: 'claude-code', sessionId: CLAUDE.sessionId, tab: { ...KEPT, review: true } }]) &&
      json(state.woken) === json(['r1']) && json(state.delivered.map((d) => [d.terminalId, d.text])) === json([['r1', 'mensaje 710']]),
    json({ reopened: state.reopened, woken: state.woken, delivered: state.delivered }));
  check('7.13 mandado, sale del archivo y suelta su reclamo', store.get(id(710)) === null && (await store.claimOf(id(710))) === null);
  state.now += 60_000;
  await pass(scheduler);
  await pass(scheduler);
  check('7.14 una vez: ni otra pestana ni otro envio', state.reopened.length === 1 && state.delivered.length === 1 && state.tabs.length === 2);
  await scheduler.stop();
}

{
  // La abrieron antes de su hora: manda la que hay, y cerrarla lo vuelve a decidir.
  const { state, make } = world('w71');
  const { store, scheduler } = make();
  await store.load();
  scheduler.start();
  await store.add(owned(715));
  await closeKeeping(state, scheduler);
  state.tabs = [{ terminalId: 't9', agent: 'claude-code', sessionId: CLAUDE.sessionId, alive: false }];
  check('7.15 abierta otra vez a mano: es de esa pestana', stateOf(scheduler, id(715))?.terminalId === 't9' && stateOf(scheduler, id(715))?.closedTab === undefined);
  await scheduler.dropKept(() => true);
  check('7.16 quitar una rama no cancela lo de una que tiene pestana', store.get(id(715)) !== null);
  state.now = T0 + 61_000;
  await pass(scheduler);
  check('7.17 a la hora va por ella, sin abrir otra', json(state.woken) === json(['t9']) && state.reopened.length === 0 && state.delivered.length === 1);
  await store.add(owned(716, { keep: KEPT, sendAt: T0 + 5 * HOUR }));
  await scheduler.dropOwner(CLAUDE);
  check('7.18 cerrarla sin mantener lo cancela, aunque antes se hubiera mantenido', store.get(id(716)) === null);
  await scheduler.stop();
}

{
  // Dos de la misma conversacion, a la misma hora.
  const { state, make } = world('w72');
  const { store, scheduler } = make();
  await store.load();
  scheduler.start();
  await store.add(owned(720));
  await store.add(owned(721, { createdAt: T0 + 1 }));
  await closeKeeping(state, scheduler);
  let opened;
  state.holdReopen = new Promise((resolve) => {
    opened = resolve;
  });
  state.now = T0 + 61_000;
  await waitFor(() => !scheduler.ticking);
  await scheduler.tick();
  await waitFor(() => state.reopened.length > 0);
  await scheduler.tick();
  check('7.19 mientras la primera se abre, la segunda espera: no abre otra pestana',
    state.reopened.length === 1 && stateOf(scheduler, id(721))?.state === 'waiting' && stateOf(scheduler, id(720))?.state === 'sending', json(scheduler.snapshot()));
  state.holdReopen = null;
  opened();
  await waitFor(() => scheduler.inFlight.size === 0);
  await pass(scheduler);
  check('7.20 y espera su turno en esa', state.delivered.length === 1 && stateOf(scheduler, id(721))?.terminalId === 'r1');
  state.now += SCHEDULED_COOLDOWN_MS + 1000;
  state.activity.set('r1', 'idle');
  await pass(scheduler);
  check('7.21 pasada la espera, sale por la misma pestana',
    json(state.delivered.map((d) => [d.terminalId, d.text])) === json([['r1', 'mensaje 720'], ['r1', 'mensaje 721']]) && state.reopened.length === 1 && store.size === 0,
    json(state.delivered));
  await scheduler.stop();
}

{
  // Dos instancias: ninguna la tiene abierta.
  const { state, make } = world('w73');
  const a = make(7001);
  const b = make(7002);
  await a.store.load();
  a.scheduler.start();
  await a.store.add(owned(730));
  await closeKeeping(state, a.scheduler);
  await b.store.load();
  b.scheduler.start();
  // Que termine la primera vuelta de B antes de adelantar la hora, o lo toma ella.
  await pass(b.scheduler);
  let opened;
  state.holdReopen = new Promise((resolve) => {
    opened = resolve;
  });
  state.now = T0 + 61_000;
  await waitFor(() => !a.scheduler.ticking);
  await a.scheduler.tick();
  await waitFor(() => state.reopened.length > 0);
  await pass(b.scheduler);
  check('7.22 dos instancias: la abre una sola', state.reopened.length === 1 && stateOf(b.scheduler, id(730))?.note?.key === 'scheduledWaitOtherInstance',
    json(stateOf(b.scheduler, id(730))));
  state.holdReopen = null;
  opened();
  await waitFor(() => a.scheduler.inFlight.size === 0);
  await pass(b.scheduler);
  check('7.23 y lo manda esa, una vez', json(state.delivered.map((d) => d.by)) === json([7001]) && state.reopened.length === 1);
  await a.scheduler.stop();
  await b.scheduler.stop();
}

{
  // La app estaba cerrada a esa hora, y se abre mucho despues.
  const { state, make } = world('w74');
  const { store, scheduler } = make();
  await store.load();
  await store.add(owned(740, { keep: KEPT }));
  state.now = T0 + 60_000 + SCHEDULE_LATE_LIMIT_MS + 1000;
  scheduler.start();
  await pass(scheduler);
  await waitFor(() => state.tabs.length === 1);
  check('7.24 mas de una hora tarde no se manda, y su pestana vuelve, dormida, con el motivo',
    state.delivered.length === 0 && state.woken.length === 0 && json(state.tabs.map((tab) => [tab.sessionId, tab.alive])) === json([[CLAUDE.sessionId, false]]) &&
      stateOf(scheduler, id(740))?.terminalId === 'r1' && stateOf(scheduler, id(740))?.note?.key === 'scheduledMissed', json(scheduler.snapshot()));
  await pass(scheduler);
  state.tabs = [];
  await pass(scheduler);
  await pass(scheduler);
  check('7.25 una vez: en las vueltas siguientes no la vuelve a abrir', state.reopened.length === 1, json(state.reopened));
  await scheduler.stop();
  // La app se cerro justo despues de anotar la falla: al arrancar otra vez, vuelve.
  const second = make();
  await second.store.load();
  second.scheduler.start();
  await pass(second.scheduler);
  await waitFor(() => state.reopened.length === 2);
  check('7.26 y en el arranque siguiente, si sigue sin pestana, vuelve', state.reopened.length === 2 && state.tabs.length === 1 && state.delivered.length === 0);
  await second.scheduler.stop();
}

{
  // No se puede abrir: su carpeta ya no esta.
  const { state, make } = world('w75');
  const { store, scheduler } = make();
  await store.load();
  scheduler.start();
  await store.add(owned(750));
  await closeKeeping(state, scheduler);
  state.reopenFails = { key: 'scheduledFolderGone' };
  state.now = T0 + 61_000;
  await pass(scheduler);
  await pass(scheduler);
  await pass(scheduler);
  const gone = stateOf(scheduler, id(750));
  check('7.27 la carpeta ya no esta: no se envio, lo dice, y no lo intenta en cada vuelta',
    gone?.state === 'failed' && gone.note?.key === 'scheduledFolderGone' && json(gone.closedTab) === json(KEPT) && state.reopened.length === 1 && state.delivered.length === 0,
    json({ gone, reopened: state.reopened.length }));
  state.reopenFails = null;
  check('7.28 "Enviar ahora" lo vuelve a intentar', (await scheduler.sendNow(id(750))) === 'ok');
  await pass(scheduler);
  check('7.29 y con la carpeta de vuelta, la abre y lo manda', state.reopened.length === 2 && state.delivered.length === 1 && store.size === 0);
  await scheduler.stop();
}

{
  // La abren a mano justo cuando el reloj la iba a abrir.
  const { state, make } = world('w76');
  const { store, scheduler } = make();
  await store.load();
  scheduler.start();
  await store.add(owned(760));
  await closeKeeping(state, scheduler);
  let opened;
  state.holdReopen = new Promise((resolve) => {
    opened = resolve;
  });
  state.now = T0 + 61_000;
  await waitFor(() => !scheduler.ticking);
  await scheduler.tick();
  await waitFor(() => state.reopened.length > 0);
  state.tabs = [{ terminalId: 't5', agent: 'claude-code', sessionId: CLAUDE.sessionId, alive: true }];
  state.activity.set('t5', 'busy');
  state.holdReopen = null;
  opened();
  await waitFor(() => scheduler.inFlight.size === 0);
  check('7.30 ya tenia pestana: no le escribe sin mirar si esta libre', state.delivered.length === 0 && state.woken.length === 0 && store.get(id(760))?.failure === undefined);
  await pass(scheduler);
  check('7.31 con el agente trabajando, espera como cualquiera', stateOf(scheduler, id(760))?.note?.key === 'scheduledWaitBusy' && state.delivered.length === 0);
  state.activity.set('t5', 'idle');
  await pass(scheduler);
  check('7.32 y libre, va por esa', json(state.delivered.map((d) => d.terminalId)) === json(['t5']) && state.reopened.length === 1);
  await scheduler.stop();
}

{
  // Lo que hoy frena a una dormida tambien frena a una cerrada.
  const { state, make } = world('w77');
  const { store, scheduler } = make();
  await store.load();
  scheduler.start();
  await store.add(owned(770));
  await closeKeeping(state, scheduler);
  state.now = T0 + 61_000;
  state.enabled = false;
  await pass(scheduler);
  check('7.33 en pausa no se abre nada', stateOf(scheduler, id(770))?.state === 'paused' && state.reopened.length === 0);
  state.enabled = true;
  state.elsewhere = true;
  await pass(scheduler);
  check('7.34 la conversacion abierta en otro programa: espera, sin abrirla', stateOf(scheduler, id(770))?.note?.key === 'scheduledWaitElsewhere' && state.reopened.length === 0);
  state.elsewhere = false;
  state.capable = false;
  await pass(scheduler);
  await waitFor(() => state.tabs.length === 1);
  check('7.35 su CLI ya no se puede usar: no se manda, y vuelve para que se vea',
    store.get(id(770))?.failure?.key === 'scheduleUnsupported' && state.delivered.length === 0 && state.woken.length === 0 && state.tabs.length === 1);
  await scheduler.stop();

  const other = world52('w77b');
  await other.store.load();
  other.state.others = true;
  other.scheduler.start();
  await other.store.add({ ...message(771, CODEX, T0 + 1000), keep: KEPT });
  other.state.now = T0 + 2000;
  await pass(other.scheduler);
  check('7.36 con otra instancia corriendo y una CLI que no dice si otro la tiene: el minuto de espera, sin abrirla',
    other.state.reopened.length === 0 && stateOf(other.scheduler, id(771))?.note?.key === 'scheduledWaitGrace');
  other.state.now = T0 + 2000 + SCHEDULED_OTHER_INSTANCE_GRACE_MS + 100;
  await pass(other.scheduler);
  check('7.37 pasado el minuto, la abre y lo manda', other.state.reopened.length === 1 && other.state.delivered.length === 1);
  await other.scheduler.stop();
}

{
  // La cierran manteniendo el envio justo cuando se le estaba abriendo la CLI.
  const { state, make } = world('w78');
  const { store, scheduler } = make();
  await store.load();
  state.tabs = [{ terminalId: 't1', agent: 'claude-code', sessionId: CLAUDE.sessionId, alive: false }];
  scheduler.start();
  await store.add(owned(780));
  state.now = T0 + 61_000;
  let answer;
  state.holdDelivery = new Promise((resolve) => {
    answer = resolve;
  });
  await waitFor(() => !scheduler.ticking);
  await scheduler.tick();
  await waitFor(() => state.delivered.length === 1);
  await closeKeeping(state, scheduler);
  state.holdDelivery = null;
  answer({ kind: 'not-ready' });
  await waitFor(() => scheduler.inFlight.size === 0);
  check('7.38 no se le habia escrito nada: no es una falla', store.get(id(780)) !== null && store.get(id(780))?.failure === undefined, json(store.list()));
  await pass(scheduler);
  check('7.39 y se manda en una pestana nueva', state.reopened.length === 1 && state.delivered.at(-1)?.terminalId === 'r1' && store.size === 0, json(state.delivered));

  // Lo mismo, pero a medio escribir: no se sabe si llego, y no se reintenta.
  await store.add(owned(781, { sendAt: state.now + 1000 }));
  state.now += 60_000;
  state.activity.set('r1', 'idle');
  state.holdDelivery = new Promise((resolve) => {
    answer = resolve;
  });
  const before = state.delivered.length;
  await waitFor(() => !scheduler.ticking);
  await scheduler.tick();
  await waitFor(() => state.delivered.length === before + 1);
  await closeKeeping(state, scheduler);
  state.holdDelivery = null;
  answer({ kind: 'interrupted' });
  await waitFor(() => scheduler.inFlight.size === 0);
  await pass(scheduler);
  await waitFor(() => state.tabs.length === 1);
  check('7.40 a medio escribir: "no se sabe si llego", sin reintentar, y la pestana vuelve para que se vea',
    store.get(id(781))?.failure?.key === 'scheduledUncertainWrite' && state.delivered.length === before + 1 && state.tabs.length === 1 && state.tabs[0].alive === false,
    json({ list: store.list(), tabs: state.tabs }));
  await scheduler.stop();
}

{
  // La app se apaga mientras se abria.
  const { state, make } = world('w79');
  const { store, scheduler } = make();
  await store.load();
  scheduler.start();
  await store.add(owned(790));
  await closeKeeping(state, scheduler);
  state.now = T0 + 61_000;
  let answer;
  state.holdDelivery = new Promise((resolve) => {
    answer = resolve;
  });
  await waitFor(() => !scheduler.ticking);
  await scheduler.tick();
  await waitFor(() => state.delivered.length === 1);
  await scheduler.stop();
  state.tabs = [];
  answer({ kind: 'not-ready' });
  await waitFor(() => scheduler.inFlight.size === 0);
  check('7.41 apagarse a mitad, sin haber escrito nada, no lo da por fallado: queda para el proximo arranque',
    store.get(id(790)) !== null && store.get(id(790))?.failure === undefined && (await store.claimOf(id(790))) === null, json(store.list()));
}

{
  // Lo mismo con una pestana dormida que nadie cerro: la app se apaga mientras arranca su CLI.
  const { state, make } = world('w79b');
  const { store, scheduler } = make();
  await store.load();
  state.tabs = [{ terminalId: 't1', agent: 'claude-code', sessionId: CLAUDE.sessionId, alive: false }];
  scheduler.start();
  await store.add(owned(791));
  state.now = T0 + 61_000;
  let answer;
  state.holdDelivery = new Promise((resolve) => {
    answer = resolve;
  });
  await waitFor(() => !scheduler.ticking);
  await scheduler.tick();
  await waitFor(() => state.delivered.length === 1);
  await scheduler.stop();
  state.tabs = [];
  answer({ kind: 'gone' });
  await waitFor(() => scheduler.inFlight.size === 0);
  check('7.41b y tampoco con una dormida que nadie cerro',
    store.get(id(791)) !== null && store.get(id(791))?.keep === undefined && store.get(id(791))?.failure === undefined && (await store.claimOf(id(791))) === null,
    json(store.list()));
}

{
  // Cancelar uno de una pestana cerrada, y quitar la rama donde se iba a abrir.
  const { state, make } = world('w80');
  const { store, scheduler } = make();
  await store.load();
  scheduler.start();
  await store.add(owned(800, { sendAt: T0 + 5 * HOUR }));
  await store.add(owned(801, { sendAt: T0 + 6 * HOUR, sessionId: 'c1b2c3d4-0000-4000-8000-00000000000c' }));
  await closeKeeping(state, scheduler);
  await scheduler.keepOwner({ agent: 'claude-code', sessionId: 'c1b2c3d4-0000-4000-8000-00000000000c' }, { cwd: 'D:\\proyecto.worktrees\\rama', label: '' });
  await scheduler.dropKept((cwd) => cwd.startsWith('D:\\proyecto.worktrees'));
  check('7.42 quitar una rama cancela lo que se iba a abrir en su carpeta, y nada mas', store.get(id(801)) === null && store.get(id(800)) !== null);
  check('7.43 y se avisa', state.published.at(-1)?.map((m) => m.id).join() === id(800), json(state.published.at(-1)));
  const cancelled = await scheduler.cancel(id(800));
  check('7.44 cancelar con la pestana cerrada devuelve su texto', cancelled.kind === 'removed' && cancelled.message.text === 'mensaje 800' && store.size === 0);
  await scheduler.stop();
}

{
  // Lo que ata las piezas en el servidor, contra el fuente: aca no se abre un socket ni una pty.
  const source = async (name) => (await readFile(new URL(`../src/${name}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  const socket = await source('terminal-socket.ts');
  const handler = (type) => socket.match(new RegExp(`case '${type.replace('.', '\\.')}': \\{[\\s\\S]*?\\n        \\}\\n`))?.[0] ?? '';
  const closing = handler('terminal.close');
  check('7.50 cerrar manteniendo: se guarda antes de cerrar, y si no se pudo guardar no se cierra',
    /scheduler\.keepOwner\(owner, \{ cwd: tab\.cwd, label: tab\.label, .*\}\)\.then\(\n\s+\(\) => close\(true\),\n\s+\(error: unknown\) => \{(?:(?!close\()[\s\S])*?sendError\(socket, 'schedule-failed', serverText\('scheduleSaveFailed'\), detail\);\n\s+\},\n\s+\);\n\s+break;/.test(closing) &&
      /if \(message\.keepScheduled !== true \|\| tab === null \|\| owner === null\) \{\n\s+close\(false\);\n\s+break;/.test(closing));
  check('7.51 y cerrada asi no se cancela lo programado; cualquier otro cierre, si',
    /if \(draftOwner !== null && !keepScheduled\) \{\n\s+void scheduler\.dropOwner\(draftOwner\)/.test(socket) && /const dropTab = \(terminalId: TerminalId, keepScheduled = false\)/.test(socket));
  check('7.52 una conversacion con algo programado no se archiva', /\[\.\.\.registry\.list\(\), \.\.\.scheduled\.list\(\)\]\.map\(\(\{ sessionId \}\) => sessionId\)/.test(handler('session.archive')));
  check('7.53 cancelar sin pestana deja el texto en el cuadro de su conversacion', /\n\s+drafts\.leave\(\{ agent, sessionId \}, text\);/.test(handler('schedule.cancel')));
  check('7.53b y el de una que nunca empezo, que no tiene fila en la barra, vuelve con su pestana',
    /!\(await history\.exists\(keep\.cwd, sessionId\)\)\) \{\n\s+const back = await registry\.reopen\(\{ agent, sessionId, \.\.\.keep \}\)/.test(handler('schedule.cancel')));
  const removing = handler('worktree.remove');
  check('7.54 quitar una rama cancela lo de sus pestanas ya cerradas, despues de quitarla',
    /const folder = worktrees\.folderOf\(worktreeId\);/.test(removing) && /\(outcome\) => \{[\s\S]*?scheduler\.dropKept\(\(cwd\) => relativeUnder\(cwd, folder, process\.platform\) !== null\)/.test(removing));
  check('7.55 y el socket dice por que no se pudo reabrir',
    /if \(code === 'invalid-cwd'\) return \{ kind: 'failed', note: serverText\('scheduledFolderGone'\) \};\n\s+if \(code === 'too-many-terminals'\) return \{ kind: 'failed', note: serverText\('scheduledTooManyTabs', \{ max: MAX_TERMINALS \}\) \};\n\s+throw error;/.test(socket));
  const registry = await source('terminal-registry.ts');
  const reopen = registry.match(/async reopen\([\s\S]*?\n {2}\}\n/)?.[0] ?? '';
  const settled = reopen.slice(reopen.lastIndexOf('await '));
  check('7.56 reabrir: con la conversacion ya abierta es esa, y nada espera entre mirarlo y ponerla',
    /const present = this\.list\(\)\.find\(\(open\) => open\.agent === tab\.agent && open\.sessionId === tab\.sessionId\);\n\s+if \(present !== undefined\) return \{ terminal: present, opened: false \};/.test(settled) &&
      /this\.terminals\.size >= MAX_TERMINALS/.test(settled) && /this\.addAsleep\(tab, worktree\)/.test(settled) && !/this\.wake\(/.test(reopen));
  check('7.57 apagandose no guarda las pestanas: una que se abria pisaria a todas las demas',
    /async disposeAll\(\): Promise<void> \{\n\s+this\.disposed = true;/.test(registry) && /private persist\(\): void \{\n\s+if \(this\.disposed\) return;/.test(registry) && /if \(this\.disposed\) throw/.test(settled));

  // Y en la web. Andando, con el navegador: `docs/herramientas/programar/prueba-cerrada.mjs`.
  const web = async (name) => (await readFile(new URL(`../../web/src/${name}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  const [app, sidebar, panel, removal] = await Promise.all(['App.tsx', 'Sidebar.tsx', 'ClosedScheduledMenu.tsx', 'WorktreeRemoveDialog.tsx'].map(web));
  check('7.60 la barra recibe los de las cerradas, y "Enviar ahora" solo con la funcion encendida',
    /const closedScheduled = useMemo\(\(\) => scheduledClosed\(scheduled\.messages\), \[scheduled\.messages\]\);/.test(app) &&
      /closedScheduled=\{closedScheduled\}\n\s+onCancelScheduled=\{scheduled\.cancel\}\n\s+onSendScheduledNow=\{schedulingOn \? scheduled\.sendNow : undefined\}/.test(app));
  check('7.61 la linea no depende de que la conversacion tenga fila, ni de que su proyecto este desplegado',
    /\{scheduledLine !== null && \(\n\s+<button\n\s+className=\{`sidebar-scheduled-line/.test(sidebar) && sidebar.indexOf('sidebar-scheduled-line') < sidebar.indexOf('className="sidebar-scroll"'));
  const archiving = [...sidebar.slice(sidebar.indexOf('export function Sidebar(')).matchAll(/(?:archiveCandidatesByAgent|sessionsToArchiveBefore|projectArchivePlan)\([^)]*\)/g)].map(([call]) => call);
  check('7.62 ninguna forma de archivar ofrece una con algo programado: el servidor la rechaza',
    archiving.length === 3 && archiving.every((call) => call.includes('busySessionIds')) && /session\.archived \|\| !busySessionIds\.has\(session\.sessionId\)/.test(sidebar) &&
      /openSessionIds=\{busySessionIds\}/.test(sidebar), json(archiving));
  check('7.63 el panel no manda ni cancela uno que se esta mandando, y el foco no cae en ningun boton',
    (panel.match(/disabled=\{!actionable\}/g) ?? []).length === 2 && /panelRef\.current\?\.focus\(\)/.test(panel) && /tabIndex=\{-1\}/.test(panel) && !/autoFocus/.test(panel));
  check('7.64 quitar una rama cuenta tambien lo de las que se cerraron manteniendo el envio, por su carpeta',
    /scheduledCountFor\(closing\.map\(\(tab\) => tab\.terminalId\), plan\.path\)/.test(removal) &&
      /\.\.\.closedScheduled\.filter\(\(\{ closedTab \}\) => closedTab !== undefined && relativeUnder\(closedTab\.cwd, folder, platform\) !== null\)/.test(app));
}

await rm(dir, { recursive: true, force: true });
console.log(failures === 0 ? '\nTodo bien.' : `\n${failures} FALLO(S)`);
process.exit(failures === 0 ? 0 : 1);
