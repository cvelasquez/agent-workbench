/**
 * Chequeo de corregir lo que se mando (hito 44, §4.16): el mensaje detenido
 * que vuelve al cuadro, volver a antes de un mensaje y la lista que sigue sola.
 *
 *   npx tsx scripts/check-prompt-editing.mjs
 *
 * Lo que se rompe en silencio:
 *
 *  - **Esconder lo que no se deshizo.** El JSONL de Claude Code es un arbol, y
 *    no todo lo que no cuelga de la linea anterior es una rama abandonada: los
 *    resultados de herramientas en paralelo y `/compact` tambien lo hacen. Si
 *    la regla se equivoca, el hilo pierde mensajes buenos sin que nada falle.
 *  - **Dar por devuelto un mensaje que la CLI entrego.** La app vaciaria la caja
 *    de la CLI y lo pondria otra vez en el cuadro: saldria dos veces.
 *  - **Elegir otro mensaje u otra opcion en el menu de rewind.** Deshacer
 *    codigo no tiene vuelta atras: el menu se lee de pantallas medidas, con
 *    redibujos a medias, y ante cualquier duda se cierra sin elegir.
 *  - **Que lo escondido vuelva** al dejar de mirar la conversacion y volver.
 *  - **La lista**: un año o un decimal tomados por lista, o la renumeracion
 *    que pisa otra lista.
 *
 * El seguidor real corre sobre un JSONL inventado con la forma medida: el home
 * apunta a una carpeta temporal antes de importar nada, y nunca se lee
 * `~/.claude`. No carga node-pty.
 */

import { appendFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = await mkdtemp(path.join(tmpdir(), 'agent-workbench-check-prompt-'));
process.env.HOME = root;
process.env.USERPROFILE = root;

const shared = await import('@agent-workbench/shared');
const { BranchTracker } = await import('../src/agents/claude-code/branch-tracker.ts');
const { ConversationFollower } = await import('../src/agents/claude-code/conversation-follower.ts');
const { ClaudeCodeSessionFollower } = await import('../src/agents/claude-code/session-follower.ts');
const { ModelVariantRegistry } = await import('../src/agents/claude-code/model-variants.ts');
const { sessionFilePath } = await import('../src/agents/claude-code/paths.ts');
const { findHandedBack, settledAfter } = await import('../src/agents/claude-code/handback.ts');
const rewindMenu = await import('../src/agents/claude-code/rewind-menu.ts');
const { promptKey, rewindTargetFrom } = await import('../src/rewind-target.ts');
const codexRewind = await import('../src/agents/codex/rewind.ts');
const { CODEX_REWIND_SCREENS } = await import('./fixtures/codex-rewind-screens.mjs');
const { reclaimQueuedSubmits } = await import('../src/queued-submits.ts');
const { createPtyScreen } = await import('../src/pty-screen.ts');
const { ConversationHub } = await import('../src/conversation-hub.ts');
const { createClaudeCodeAdapter } = await import('../src/agents/claude-code/index.ts');
const { continueList } = await import('../../web/src/list-continuation.ts');
const rewindUi = await import('../../web/src/rewind-ui.ts');

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FALLO'} ${label}${extra ? ' - ' + extra : ''}`);
  if (!ok) failures++;
};
const json = (value) => JSON.stringify(value);
const same = (a, b) => json(a) === json(b);

// --- Lineas del JSONL, con la forma medida (2.1.301) ------------------------

const T0 = Date.parse('2026-10-15T20:00:00.000Z');
const at = (seconds) => new Date(T0 + seconds * 1_000).toISOString();
const user = (uuid, parent, text, seconds = 0) => ({
  type: 'user', uuid, parentUuid: parent, timestamp: at(seconds), isSidechain: false,
  message: { role: 'user', content: text },
});
const assistant = (uuid, parent, text, seconds = 1) => ({
  type: 'assistant', uuid, parentUuid: parent, timestamp: at(seconds), isSidechain: false,
  message: {
    role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text }],
    usage: { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  },
});
const toolUse = (uuid, parent, id, name = 'Read', input = { file_path: 'a.txt' }) => ({
  type: 'assistant', uuid, parentUuid: parent, timestamp: at(1), isSidechain: false,
  message: { role: 'assistant', model: 'claude-opus-5', content: [{ type: 'tool_use', id, name, input }] },
});
const toolResult = (uuid, parent, id) => ({
  type: 'user', uuid, parentUuid: parent, timestamp: at(1), isSidechain: false,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
});
const attachment = (uuid, parent) => ({
  type: 'attachment', uuid, parentUuid: parent, timestamp: at(0), isSidechain: false, attachment: { type: 'date' },
});
const turnEnd = (uuid, parent) => ({ type: 'system', subtype: 'turn_duration', uuid, parentUuid: parent, durationMs: 1000, isSidechain: false });
const interruptedMarker = (uuid, parent, seconds = 3) => ({
  type: 'user', uuid, parentUuid: parent, timestamp: at(seconds), isSidechain: false,
  message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] },
});
const compact = (uuid, logical) => ({
  type: 'system', subtype: 'compact_boundary', uuid, parentUuid: null, logicalParentUuid: logical, isSidechain: false,
});
const jsonl = (records) => records.map((record) => JSON.stringify(record)).join('\n') + '\n';

/** Lo que el seguidor de Claude Code entrega, de un archivo entero. */
async function visibleOf(records) {
  const file = path.join(root, `seguido-${Math.random().toString(36).slice(2)}.jsonl`);
  await writeFile(file, jsonl(records));
  const follower = new ConversationFollower(file);
  const first = await follower.poll();
  return { follower, first, ids: follower.getTail(1000).events.map((event) => event.eventId) };
}

// --- A. El arbol de la conversacion ----------------------------------------

{
  const tracker = new BranchTracker();
  const feed = (uuid, parent, prompt = false, mayBranch = prompt) => tracker.observe({ uuid, parent, prompt, mayBranch, speaks: true });
  feed('p1', null, true);
  feed('a1', 'p1');
  feed('t1', 'a1');
  feed('t2', 't1');
  feed('r1', 't1', false, false);
  feed('r2', 't2', false, false);
  feed('a2', 'r2');
  check('A1 herramientas en paralelo: cada resultado cuelga de su llamada y no se esconde nada', tracker.hiddenCount() === 0);
  feed('p2', 'a2', true);
  feed('b2', 'p2');
  const changed = feed('p3', 'a2', true);
  check('A2 volver a antes de un mensaje con respuesta: se esconde ese mensaje y lo que cuelga de el', changed && tracker.isHidden('p2') && tracker.isHidden('b2'));
  check('A2 lo del camino se ve, resultados en paralelo incluidos', ['p1', 'a1', 't1', 't2', 'r1', 'r2', 'a2', 'p3'].every((uuid) => !tracker.isHidden(uuid)));
}
{
  const tracker = new BranchTracker();
  const feed = (uuid, parent, prompt = false, mayBranch = prompt) => tracker.observe({ uuid, parent, prompt, mayBranch, speaks: true });
  feed('p1', null, true);
  feed('a1', 'p1');
  feed('e1', 'a1');
  feed('c1', 'e1');
  check('A3 /compact, con el padre en logicalParentUuid: nada escondido', tracker.hiddenCount() === 0);
  feed('s1', 'c1', true);
  check('A3 el mensaje despues de compactar sigue la misma rama', tracker.hiddenCount() === 0);
}
{
  const tracker = new BranchTracker();
  const feed = (uuid, parent, prompt = false, mayBranch = prompt) => tracker.observe({ uuid, parent, prompt, mayBranch, speaks: true });
  feed('p1', null, true);
  feed('a1', 'p1');
  feed('d1', 'a1');
  feed('x', 'd1', true);
  feed('x-att', 'x');
  check('A4 retirar un mensaje que no es del usuario: no', tracker.withdraw('a1') === false);
  check('A4 retirar el mensaje detenido: esconde el y lo que cuelga', tracker.withdraw('x') === true && tracker.isHidden('x') && tracker.isHidden('x-att'));
  check('A4 retirarlo otra vez no cambia nada', tracker.withdraw('x') === false && tracker.withdrawnFrom() === 'x');
  feed('y', 'd1', true);
  check('A4 el mensaje corregido cuelga de antes: la CLI lo confirma y se olvida el retiro',
    tracker.withdrawnFrom() === null && tracker.isHidden('x') && !tracker.isHidden('y'));
}
{
  const tracker = new BranchTracker();
  const feed = (uuid, parent, prompt = false, mayBranch = prompt, speaks = true) =>
    tracker.observe({ uuid, parent, prompt, mayBranch, speaks });
  feed('p1', null, true);
  feed('a1', 'p1');
  feed('x', 'a1', true);
  feed('x-1', 'x', false, false, false);
  tracker.withdraw('x');
  feed('x-2', 'x-1', false, false, false);
  check('A5 un adjunto del mensaje retirado que llega tarde no lo vuelve a mostrar',
    tracker.isHidden('x') && tracker.isHidden('x-2') && tracker.withdrawnFrom() === 'x');
  feed('x-sigue', 'x-2');
  check('A5 si la CLI sigue hablando en la rama retirada, vuelve a verse', !tracker.isHidden('x') && tracker.withdrawnFrom() === null);
}
{
  const tracker = new BranchTracker();
  const feed = (uuid, parent, prompt = false, mayBranch = prompt) => tracker.observe({ uuid, parent, prompt, mayBranch, speaks: true });
  feed('p1', null, true);
  feed('a1', 'p1');
  feed('p2', 'a1', true);
  feed('a2', 'p2');
  feed('n', null, true);
  check('A6 volver a antes del primer mensaje: el mensaje nuevo es raiz y todo lo anterior se esconde',
    ['p1', 'a1', 'p2', 'a2'].every((uuid) => tracker.isHidden(uuid)) && !tracker.isHidden('n'));
}

// --- B. El seguidor de Claude Code, con lineas medidas ----------------------

{
  // c02: el mensaje equivocado (con sus adjuntos) y el corregido, los dos raiz.
  const { ids, first } = await visibleOf([
    user('x', null, 'Mensaje equivocado'),
    attachment('x1', 'x'),
    user('y', null, 'Responde solo con la palabra hola', 5),
    attachment('y1', 'y'),
    assistant('y2', 'y1', 'hola', 6),
    turnEnd('y3', 'y2'),
  ]);
  check('B1 el mensaje detenido y reenviado no se ve; el corregido y su respuesta si', same(ids, ['y', 'y2']), json(ids));
  check('B1 la primera lectura avisa el reinicio', first.reset === true);
}
{
  // 233bd1a7:647/649 de la medicion: dos hermanos que cuelgan del mismo resumen.
  const { ids } = await visibleOf([
    user('p1', null, 'primero'),
    assistant('a1', 'p1', 'uno'),
    turnEnd('d1', 'a1'),
    { type: 'system', subtype: 'away_summary', uuid: 's1', parentUuid: 'd1', isSidechain: false },
    user('x', 's1', 'el video esta muy bueno'),
    user('y', 's1', 'el video esta muy bueno, corregido', 8),
    assistant('a2', 'y', 'ok', 9),
  ]);
  check('B2 un mensaje deshecho en medio de la conversacion: solo se esconde el', same(ids, ['p1', 'a1', 'y', 'a2']), json(ids));
}
{
  const { ids } = await visibleOf([
    user('p1', null, 'lee los dos'),
    toolUse('t1', 'p1', 'tu1'),
    toolUse('t2', 't1', 'tu2'),
    toolResult('r1', 't1', 'tu1'),
    toolResult('r2', 't2', 'tu2'),
    assistant('a1', 'r2', 'listo'),
    compact('c1', 'a1'),
    user('p2', 'c1', 'sigue'),
  ]);
  // Desde el 20-10-2026 la marca de la compactacion es el aviso "Contexto compactado" (§6.37): c1 se ve.
  check('B3 herramientas en paralelo y /compact: no se esconde nada', same(ids, ['p1', 't1', 't2', 'r1', 'r2', 'a1', 'c1', 'p2']), json(ids));
}
{
  // Incremental: el mensaje llega, se retira (la CLI no escribe nada), y despues el corregido.
  const file = path.join(root, 'incremental.jsonl');
  await writeFile(file, jsonl([user('p1', null, 'hola'), assistant('a1', 'p1', 'que tal'), turnEnd('d1', 'a1'), user('x', 'd1', 'me equivoque')]));
  const follower = new ConversationFollower(file);
  await follower.poll();
  check('B4 antes de retirarlo, el mensaje se ve', follower.getTail(10).events.some((event) => event.eventId === 'x'));
  check('B4 retirarlo cambia lo que se ve', follower.withdrawFrom('x') === true && follower.withdrawnFrom() === 'x');
  check('B4 y deja de entregarse', !follower.getTail(10).events.some((event) => event.eventId === 'x'));
  await appendFile(file, jsonl([user('y', 'd1', 'ahora si'), assistant('a2', 'y', 'bien')]));
  const next = await follower.poll();
  const ids = follower.getTail(10).events.map((event) => event.eventId);
  check('B4 el corregido llega como agregado: lo escondido no cambio, el retirado sigue afuera y el retiro se olvida',
    same(next.added.map((event) => event.eventId), ['y', 'a2']) && same(ids, ['p1', 'a1', 'y', 'a2']) && follower.withdrawnFrom() === null,
    json({ reset: next.reset, ids }));
  check('B4 retirar un mensaje que ya no esta en la conversacion: no', follower.withdrawFrom('x') === false);
}
{
  // Lineas sin `parentUuid` (fixtures viejos): no abren ni cierran ramas.
  const { ids } = await visibleOf([
    { type: 'user', uuid: 'u1', timestamp: at(0), message: { role: 'user', content: 'uno' } },
    { type: 'user', uuid: 'u2', timestamp: at(1), message: { role: 'user', content: 'dos' } },
  ]);
  check('B5 sin parentUuid no se esconde nada', same(ids, ['u1', 'u2']), json(ids));
}

// --- C. El mensaje que la CLI devolvio a su caja ----------------------------

{
  const interruptedAt = T0 + 2_000;
  const lines = (records) => records.map((record) => JSON.stringify(record));
  const sent = [{ text: 'Mensaje equivocado', original: 'Mensaje equivocado', at: T0 + 500 }];
  const back = findHandedBack(lines([user('d1', null, 'antes'), user('x', 'd1', 'Mensaje equivocado', 0), attachment('x1', 'x')]), sent, interruptedAt);
  check('C1 sin respuesta ni marca despues: devuelto, con su id', same(back, [{ text: 'Mensaje equivocado', eventId: 'x' }]), json(back));
  check('C2 con la marca de interrupcion: entregado',
    findHandedBack(lines([user('x', null, 'Mensaje equivocado'), attachment('x1', 'x'), interruptedMarker('m', 'x1')]), sent, interruptedAt).length === 0);
  check('C3 con una respuesta: entregado',
    findHandedBack(lines([user('x', null, 'Mensaje equivocado'), assistant('a', 'x', 'ok')]), sent, interruptedAt).length === 0);
  check('C4 escrito bastante despues del Esc: no',
    findHandedBack(lines([user('x', null, 'Mensaje equivocado', 5)]), sent, interruptedAt).length === 0);
  check('C4 un mensaje en cola que la CLI mando detras de la interrupcion (c10), aunque sea enseguida: no',
    findHandedBack(lines([user('a', null, 'otro'), interruptedMarker('m', 'a', 2), user('x', 'm', 'Mensaje equivocado', 2)]), sent, interruptedAt).length === 0);
  check('C4 fechado unos milisegundos despues del Esc (la CLI tardo en tomar el Enter): devuelto igual',
    findHandedBack(lines([user('x', null, 'Mensaje equivocado', 2.3)]), sent, interruptedAt).length === 1);
  const wrapped = '<pasted_content id="8350">\nlinea uno\nlinea dos\n</pasted_content id="8350">';
  const longSent = [{ text: 'linea uno\nlinea dos', original: 'linea uno\nlinea dos', at: T0 }];
  check('C5 un pegado largo que la CLI envolvio en sus etiquetas casa igual',
    findHandedBack(lines([user('x', null, wrapped)]), longSent, interruptedAt).length === 1);
  const withImage = [{ text: '@"C:\\tmp\\pegada-1.png" mira esto', original: 'mira esto', at: T0 }];
  const imageBack = findHandedBack(lines([user('x', null, '@"C:\\tmp\\pegada-1.png" mira esto')]), withImage, interruptedAt);
  check('C6 vuelve el texto del cuadro, sin la referencia a la imagen', imageBack[0]?.text === 'mira esto', json(imageBack));
  check('C7 libre despues del Esc: si', settledAfter({ status: 'idle', waitingFor: null, statusUpdatedAt: interruptedAt + 300 }, interruptedAt, interruptedAt + 400));
  check('C7 libre pero de antes del Esc: no', !settledAfter({ status: 'idle', waitingFor: null, statusUpdatedAt: interruptedAt - 300 }, interruptedAt, interruptedAt + 400));
  check('C7 trabajando: no', !settledAfter({ status: 'busy', waitingFor: null, statusUpdatedAt: interruptedAt + 300 }, interruptedAt, interruptedAt + 400));
  check('C7 libre con un comando en segundo plano (`shell`): si',
    settledAfter({ status: 'shell', waitingFor: null, statusUpdatedAt: interruptedAt + 300 }, interruptedAt, interruptedAt + 400));
  check('C7 sin fecha en el estado: despues de un rato',
    !settledAfter({ status: 'idle', waitingFor: null, statusUpdatedAt: null }, interruptedAt, interruptedAt + 100) &&
      settledAfter({ status: 'idle', waitingFor: null, statusUpdatedAt: null }, interruptedAt, interruptedAt + 1_000));
}
{
  const calls = [];
  const outcome = await reclaimQueuedSubmits({
    source: {
      clearGapMs: 0,
      returnReason: 'stopped-early',
      check: async () => ({ settled: true, undelivered: ['mira esto'], withdrawn: ['x'] }),
    },
    target: () => ({ cwd: 'D:\\p', sessionId: 's' }),
    submissions: [{ text: 'mira esto', at: 1 }],
    interruptedAt: 2,
    lastClearKeyAt: () => null,
    writeClearKey: () => { calls.push('clear'); return true; },
    prefill: (text) => calls.push(`prefill:${text}`),
    withdraw: (ids) => calls.push(`withdraw:${ids.join(',')}`),
    wait: async () => undefined,
    now: () => 3,
  });
  check('C8 devuelto: vacia la caja, trae el texto al cuadro y lo esconde del hilo, en ese orden',
    outcome === 'reclaimed' && same(calls, ['clear', 'prefill:mira esto', 'withdraw:x']), json(calls));
}
{
  // La linea del mensaje llega a disco despues de la primera mirada: se sigue esperando.
  let looks = 0;
  const calls = [];
  const outcome = await reclaimQueuedSubmits({
    source: {
      clearGapMs: 0,
      returnReason: 'stopped-early',
      check: async () => {
        looks += 1;
        return looks < 3
          ? { settled: looks > 1, undelivered: [], pending: true }
          : { settled: true, undelivered: ['tarde'], withdrawn: ['z'], pending: false };
      },
    },
    target: () => ({ cwd: 'D:\\p', sessionId: 's' }),
    submissions: [{ text: 'tarde', at: 1 }],
    interruptedAt: 2,
    lastClearKeyAt: () => null,
    writeClearKey: () => { calls.push('clear'); return true; },
    prefill: (text) => calls.push(`prefill:${text}`),
    withdraw: (ids) => calls.push(`withdraw:${ids.join(',')}`),
    wait: async () => undefined,
    now: () => 3,
  });
  check('C10 la linea llega tarde a disco: se sigue mirando y se recupera',
    outcome === 'reclaimed' && looks === 3 && same(calls, ['clear', 'prefill:tarde', 'withdraw:z']), json({ outcome, looks, calls }));
}
{
  // Una sesion nueva: el archivo todavia no existe en la primera mirada. Se sigue mirando, sin tocar nada.
  const { createClaudeCodeHandback } = await import('../src/agents/claude-code/handback.ts');
  const source = createClaudeCodeHandback({
    sessionFile: () => path.join(root, 'no-existe-todavia.jsonl'),
    status: async () => ({ status: 'idle', waitingFor: null, statusUpdatedAt: Date.now() }),
  });
  const result = await source.check({ cwd: root, sessionId: 's' }, [{ text: 'hola', at: 1 }], Date.now() - 100);
  check('C11 sin archivo todavia: nada que devolver, pero pendiente', result.undelivered.length === 0 && result.pending === true, json(result));
}
{
  /*
    Una respuesta que cita un mensaje del agente (hito 67, §6.42), detenida
    enseguida. La CLI la escribe con la cita envuelta como pegada (forma medida
    con la 2.1.351) y lo mandado no la lleva: se reconoce igual, vuelve lo que se
    mando y en el cuadro la cita queda en su recuadro.
  */
  const { createClaudeCodeHandback } = await import('../src/agents/claude-code/handback.ts');
  const { detachReplyQuote, withReplyQuote } = await import('@agent-workbench/shared');
  const file = path.join(root, 'respuesta-detenida.jsonl');
  const sent = withReplyQuote('Claro', 'pera verde');
  const written = 'Claro\n\n<pasted_content id="f3e3">\n\n\n[In reply to your message]\n> pera verde\n</pasted_content id="f3e3">\n';
  check('C13 (control) lo escrito por la CLI no es lo mandado', written !== sent && written.includes('[In reply to your message]'));
  await writeFile(file, jsonl([user('d1', null, 'antes', -60), assistant('d2', 'd1', 'ok', -59), user('x', 'd2', written, 0)]));
  const interruptedAt = T0 + 1_500;
  const source = createClaudeCodeHandback({
    sessionFile: () => file,
    status: async () => ({ status: 'idle', waitingFor: null, statusUpdatedAt: interruptedAt + 300 }),
    now: () => interruptedAt + 400,
  });
  const result = await source.check({ cwd: root, sessionId: 's' }, [{ text: sent, at: T0 - 100 }], interruptedAt);
  check('C13 una respuesta con cita, detenida enseguida: devuelta, y su mensaje se retira del hilo',
    same(result.undelivered, [sent]) && same(result.withdrawn, ['x']), json(result));
  check('C13 al cuadro vuelven lo escrito y su cita por separado',
    same(detachReplyQuote(result.undelivered[0] ?? ''), { text: 'Claro', quote: 'pera verde' }));
}
{
  // Detras del mensaje, la 2.1.301 escribe adjuntos de cientos de KB (el
  // CLAUDE.md del proyecto: 270 KB en el de la app) y lineas sin uuid de la
  // peticion al modelo (16-10-2026, en uso real). El mensaje queda lejos del
  // final del archivo y tiene que encontrarse igual.
  const { createClaudeCodeHandback } = await import('../src/agents/claude-code/handback.ts');
  const file = path.join(root, 'mensaje-lejos-del-final.jsonl');
  const before = jsonl([user('d1', null, 'antes', -60), assistant('d2', 'd1', 'ok', -59)]);
  const prompt = jsonl([user('x', 'd2', 'Detenido enseguida', 0)]);
  const after = jsonl([
    { ...attachment('big1', 'x'), attachment: { type: 'instructions', content: 'x'.repeat(700 * 1024) } },
    attachment('big2', 'big1'),
    { type: 'api-request-blob', hash: 'h1', blob: 'y'.repeat(300 * 1024) },
    { type: 'api-request', id: 'r1', timestamp: at(0.4) },
    { type: 'last-prompt', lastPrompt: 'Detenido enseguida', leafUuid: 'big2' },
  ]);
  await writeFile(file, before + prompt + after);
  const interruptedAt = T0 + 1_500;
  const source = createClaudeCodeHandback({
    sessionFile: () => file,
    status: async () => ({ status: 'idle', waitingFor: null, statusUpdatedAt: interruptedAt + 300 }),
    now: () => interruptedAt + 400,
  });
  const result = await source.check({ cwd: root, sessionId: 's' }, [{ text: 'Detenido enseguida', at: T0 - 100 }], interruptedAt);
  check('C12 (control) lo escrito detras del mensaje pasa de 512 KB', Buffer.byteLength(after) > 512 * 1024);
  check('C12 un mensaje con cientos de KB escritos detras: devuelto igual',
    same(result.undelivered, ['Detenido enseguida']) && same(result.withdrawn, ['x']) && result.pending === false, json(result));

  // El de la cola que la CLI manda detras de la marca (c10), con los adjuntos
  // justo del tamano que deja la marca fuera de una ventana: la ventana tiene
  // que crecer hasta tenerla, o el mensaje pasaria por devuelto.
  const queuedFile = path.join(root, 'cola-lejos-del-final.jsonl');
  const head = jsonl([user('a', null, 'otro', -5), interruptedMarker('m', 'a', 1.6)]);
  const queued = jsonl([user('x', 'm', 'Detenido enseguida', 1.7)]);
  const pad = (bytes) => {
    const base = Buffer.byteLength(jsonl([{ ...attachment('big1', 'x'), attachment: { type: 'instructions', content: '' } }]));
    return jsonl([{ ...attachment('big1', 'x'), attachment: { type: 'instructions', content: 'x'.repeat(bytes - base) } }]);
  };
  const tail = pad(2 * 1024 * 1024 - Buffer.byteLength(queued) - 5);
  await writeFile(queuedFile, head + queued + tail);
  const queuedSource = createClaudeCodeHandback({
    sessionFile: () => queuedFile,
    status: async () => ({ status: 'idle', waitingFor: null, statusUpdatedAt: interruptedAt + 300 }),
    now: () => interruptedAt + 400,
  });
  const queuedResult = await queuedSource.check({ cwd: root, sessionId: 's' }, [{ text: 'Detenido enseguida', at: T0 - 100 }], interruptedAt);
  check('C12 (control) una ventana de 2 MB tiene el mensaje de la cola pero no la marca',
    Buffer.byteLength(queued + tail) <= 2 * 1024 * 1024 && Buffer.byteLength(queued + tail) + 20 > 2 * 1024 * 1024);
  check('C12 el de la cola, con la marca lejos del final: no se da por devuelto', queuedResult.undelivered.length === 0, json(queuedResult));
}
{
  const adapter = createClaudeCodeAdapter();
  check('C9 Claude Code declara el mensaje detenido y el menu de rewind',
    adapter.queuedSubmits?.returnReason === 'stopped-early' && typeof adapter.rewind?.run === 'function' && adapter.capabilities.rewind === true);
  adapter.dispose();
}

// --- D. El menu de rewind, leido de pantallas medidas -----------------------

const M = '\u276f';
const LIST_CURRENT = [
  `${M} Crea un archivo nota.txt con el texto uno. No hagas nada mas.`,
  '\u2594\u2594\u2594\u2594',
  '   Rewind',
  '   Restore the code and/or conversation to the point before\u2026',
  '     \u2191 1 more',
  '     Responde solo con la palabra dos',
  '     No code changes',
  `   ${M} (current)`,
  '   Enter to continue \u00b7 Esc to cancel',
];
const CONFIRM_CODE = [
  '   Rewind',
  '   Confirm you want to restore to the point before you sent this message:',
  '   \u2502 Crea un archivo nota.txt con el texto uno. No hagas nada mas.',
  '   \u2502 (14s ago)',
  '   The conversation will be forked.',
  '   The code will be restored -1 in nota.txt.',
  `   ${M} 1. Restore code and conversation`,
  '     2. Restore conversation',
  '     3. Restore code',
  '     4. Summarize from here',
  '   \u2193 5. Summarize up to here',
  '   \u26a0 Rewinding does not affect files edited manually or via bash.',
];
/** La lista como la dibujo la CLI en la pestana de la app (prueba en vivo): con lineas en blanco. */
const LIST_SPACED = [
  `${M} Responde solo con la palabra dos`,
  '\u25cf dos',
  '',
  '   Rewind',
  '',
  '   Restore the code and/or conversation to the point before\u2026',
  '',
  '     \u2191 1 more',
  '     Responde solo con la palabra dos',
  '     No code changes',
  '',
  `   ${M} (current)`,
  '',
  '   Enter to continue \u00b7 Esc to cancel',
];
/** Los mismos menus en la 2.1.351 (medidos el 17-12-2026 a 120 columnas): otro titulo y otros pies. */
const RULE = '\u2500'.repeat(40);
const LIST_351 = [
  '\u273b Baked for 0s \u00b7 done 11:21 a.m.',
  '\u2594'.repeat(40),
  '  Rewind',
  '',
  '  Restore the code and/or conversation to the point before\u2026',
  '',
  `  ${M} Prueba: crea un archivo nota.txt con el texto uno. No hagas nada m\u00e1s.`,
  '    nota.txt +1',
  '',
  '    Prueba: no hagas nada. Responde solo: pera verde',
  '    No code changes',
  '',
  '    (current)',
  '',
  '  \u2191/\u2193 to navigate \u00b7 enter to continue \u00b7 esc to cancel',
];
const CONFIRM_351_CODE = [
  '\u2594'.repeat(40),
  '  Rewind',
  '',
  '  Restore to the point before you sent this message:',
  '',
  '  \u2502 Prueba: crea un archivo nota.txt con el texto uno. No hagas nada m\u00e1s.',
  '  \u2502 (19s ago)',
  '',
  '  The conversation goes back to before this message.',
  '  The code will be restored -1 in nota.txt.',
  '',
  `  ${M} 1. Restore code and conversation`,
  '    2. Restore conversation',
  '    3. Restore code',
  '    4. Summarize from here',
  '    5. Summarize up to here',
  '    6. Never mind',
  '',
  '  \u26a0 Restored files go back whole, losing later changes by anyone. Bash changes to other files are not undone.',
  '',
  '  enter to confirm \u00b7 esc to go back',
];
{
  const list = rewindMenu.readRewindScreen(LIST_351);
  check('D2b la lista de la 2.1.351: el mensaje marcado, y el pie no es parte del bloque',
    list.kind === 'list' && list.selected === 'Prueba: crea un archivo nota.txt con el texto uno. No hagas nada m\u00e1s.' && !list.block.includes('to navigate'), json(list));
  const confirm = rewindMenu.readRewindScreen(CONFIRM_351_CODE);
  check('D2c la confirmacion de la 2.1.351, con su titulo nuevo: el mensaje citado y las seis opciones',
    confirm.kind === 'confirm' && same(confirm.quoted, ['Prueba: crea un archivo nota.txt con el texto uno. No hagas nada m\u00e1s.']) &&
      same(confirm.options.map((option) => `${option.number}${option.selected ? '*' : ''} ${option.label}`), [
        '1* Restore code and conversation', '2 Restore conversation', '3 Restore code', '4 Summarize from here', '5 Summarize up to here', '6 Never mind',
      ]), json(confirm));
  check('D2d sin el mensaje citado o sin opciones no es una confirmacion',
    rewindMenu.readRewindScreen(CONFIRM_351_CODE.filter((line) => !line.includes('\u2502'))).kind === 'none' &&
      rewindMenu.readRewindScreen(CONFIRM_351_CODE.filter((line) => !/\d\. /.test(line))).kind === 'none');
}
{
  const spaced = rewindMenu.readRewindScreen(LIST_SPACED);
  check('D0 con lineas en blanco entre titulo, explicacion y lista (la terminal de la app): se lee igual',
    spaced.kind === 'list' && spaced.selected === null, json(spaced));
  const list = rewindMenu.readRewindScreen(LIST_CURRENT);
  check('D1 la lista con "(current)" marcado: sin mensaje elegido, y el de la conversacion de arriba no cuenta',
    list.kind === 'list' && list.selected === null, json(list));
  const confirm = rewindMenu.readRewindScreen(CONFIRM_CODE);
  check('D2 la confirmacion: el mensaje citado y las cinco opciones, la primera marcada',
    confirm.kind === 'confirm' && same(confirm.quoted, ['Crea un archivo nota.txt con el texto uno. No hagas nada mas.']) &&
      same(confirm.options.map((option) => `${option.number}${option.selected ? '*' : ''} ${option.label}`), [
        '1* Restore code and conversation', '2 Restore conversation', '3 Restore code', '4 Summarize from here', '5 Summarize up to here',
      ]), json(confirm));
  check('D3 sin menu: none', rewindMenu.readRewindScreen([`${M} hola`, 'auto mode on']).kind === 'none');
  check('D4 un mensaje largo se ve como su primera linea con \u2026',
    rewindMenu.shownMatches('Necesito que revises esto con cuidado, linea por linea:\u2026', 'Necesito que revises esto con cuidado, linea por linea:'));
  check('D4 cortado por el ancho', rewindMenu.shownMatches('Crea un archivo nota.txt con el te\u2026', 'Crea un archivo nota.txt con el texto uno.'));
  check('D4 sin \u2026 tiene que ser igual', !rewindMenu.shownMatches('Crea un archivo', 'Crea un archivo nota.txt'));
  check('D4 otro texto no casa', !rewindMenu.shownMatches('Responde solo con la palabra dos', 'Responde solo con la palabra uno'));
}

/**
 * Una CLI de mentira con el menu medido: lista, confirmacion y la caja. Cuenta
 * lo que se le escribio y que opcion se ejecuto. Con `torn`, despues de cada
 * tecla la primera lectura es un redibujo a medias: la marca no esta en ningun
 * lado. Con `confirmAs`, la confirmacion se dibuja con esas lineas; con
 * `boxAs`, es lo que queda en la caja al volver.
 */
function fakeCli({ items, opens = true, quote = null, torn = false, confirmAs = null, boxAs = null, title = 'Confirm you want to restore to the point before you sent this message:' }) {
  let state = 'prompt';
  let selected = items.length;
  let option = 0;
  let options = [];
  let editor = '';
  let lastEsc = false;
  let tearNext = false;
  let clock = 0;
  const writes = [];
  const result = { restoredWith: null, restoredIndex: null };
  const shown = (text) => (text.includes('\n') ? `${text.split('\n')[0]}\u2026` : text);
  const optionsFor = (index) =>
    items.slice(index).some((item) => item.code !== 'No code changes')
      ? ['Restore code and conversation', 'Restore conversation', 'Restore code', 'Summarize from here', 'Summarize up to here']
      : ['Restore conversation', 'Summarize from here', 'Summarize up to here', 'Never mind'];
  const render = (withMarker) => {
    const marker = (on) => (on && withMarker ? `   ${M} ` : '     ');
    if (state === 'list') {
      return [
        `${M} ${items[0]?.text.split('\n')[0] ?? ''}`,
        '   Rewind',
        '   Restore the code and/or conversation to the point before\u2026',
        ...items.flatMap((item, index) => [`${marker(index === selected)}${shown(item.text)}`, `     ${item.code}`]),
        `${marker(selected === items.length)}(current)`,
        '   Enter to continue \u00b7 Esc to cancel',
      ];
    }
    if (state === 'confirm' && confirmAs !== null) return [...confirmAs];
    if (state === 'confirm') {
      const quoted = quote ?? items[selected].text.split('\n')[0];
      return [
        '   Rewind',
        `   ${title}`,
        `   \u2502 ${quoted}`,
        '   \u2502 (12s ago)',
        '   The conversation will be forked.',
        ...options.map((label, index) => `${marker(index === option)}${index + 1}. ${label}`),
      ];
    }
    return ['Claude Code', `${M} ${editor.length > 0 ? editor : 'Try "create a util logging.py that..."'}`, 'auto mode on'];
  };
  const io = {
    write(data) {
      writes.push(data);
      tearNext = torn;
      if (data === '\x1b') {
        if (state === 'prompt') {
          if (lastEsc && opens) {
            state = 'list';
            selected = items.length;
          }
          lastEsc = !lastEsc;
        } else if (state === 'list') state = 'prompt';
        else if (state === 'confirm') state = 'list';
        return true;
      }
      lastEsc = false;
      if (data === '\x1b[A') {
        if (state === 'list') selected = Math.max(0, selected - 1);
        else if (state === 'confirm') option = Math.max(0, option - 1);
      } else if (data === '\x1b[B') {
        if (state === 'list') selected = Math.min(items.length, selected + 1);
        else if (state === 'confirm') option = Math.min(options.length - 1, option + 1);
      } else if (data === '\r') {
        if (state === 'list' && selected < items.length) {
          state = 'confirm';
          options = optionsFor(selected);
          option = 0;
        } else if (state === 'confirm' && options[option]?.startsWith('Restore')) {
          result.restoredWith = options[option];
          result.restoredIndex = selected;
          editor = boxAs ?? items[selected].text.split('\n')[0];
          state = 'prompt';
        }
      } else if (data === '\x03') {
        if (state === 'prompt') editor = '';
      }
      return true;
    },
    async screen() {
      if (tearNext) {
        tearNext = false;
        return render(false);
      }
      return render(true);
    },
    async wait(ms) {
      clock += ms;
    },
    now: () => (clock += 1),
  };
  return { io, writes, result, state: () => state, editor: () => editor };
}

const FAST = { keyGapMs: 0, stepTimeoutMs: 300, pollMs: 1 };
const ITEMS = [
  { text: 'Crea un archivo nota.txt con el texto uno.', code: 'nota.txt +1' },
  { text: 'Responde solo con la palabra dos', code: 'No code changes' },
];
const request = (over = {}) => ({ firstLine: 'Crea un archivo nota.txt con el texto uno.', occurrence: 1, maxSteps: 10, restoreCode: true, ...over });
{
  const cli = fakeCli({ items: ITEMS });
  const outcome = await rewindMenu.runRewind(cli.io, request(), FAST);
  check('D5 conversacion y codigo: llega al mensaje, elige la opcion por su nombre y vacia la caja',
    outcome.kind === 'done' && outcome.codeRestored && outcome.editorCleared &&
      cli.result.restoredWith === 'Restore code and conversation' && cli.result.restoredIndex === 0 && cli.editor() === '',
    json({ outcome, result: cli.result }));
}
{
  const cli = fakeCli({ items: ITEMS });
  const outcome = await rewindMenu.runRewind(cli.io, request({ restoreCode: false }), FAST);
  check('D6 solo la conversacion: baja una opcion y elige "Restore conversation"',
    outcome.kind === 'done' && !outcome.codeRestored && cli.result.restoredWith === 'Restore conversation', json(cli.result));
}
{
  const cli = fakeCli({ items: ITEMS });
  const outcome = await rewindMenu.runRewind(cli.io, request({ firstLine: 'Responde solo con la palabra dos' }), FAST);
  check('D7 conversacion y codigo sin cambios de codigo: la CLI no lo ofrece, se elige la conversacion y se dice',
    outcome.kind === 'done' && outcome.codeRestored === false && cli.result.restoredWith === 'Restore conversation' && cli.result.restoredIndex === 1,
    json({ outcome, result: cli.result }));
}
{
  const items = [
    { text: 'sigue', code: 'No code changes' },
    { text: 'otra cosa', code: 'No code changes' },
    { text: 'sigue', code: 'No code changes' },
  ];
  const cli = fakeCli({ items });
  const outcome = await rewindMenu.runRewind(cli.io, request({ firstLine: 'sigue', occurrence: 2 }), FAST);
  check('D8 dos mensajes iguales: el segundo contando desde abajo', outcome.kind === 'done' && cli.result.restoredIndex === 0, json(cli.result));
}
{
  const cli = fakeCli({ items: ITEMS });
  const outcome = await rewindMenu.runRewind(cli.io, request({ firstLine: 'Un mensaje que no esta' }), FAST);
  check('D9 no lo encuentra: cierra el menu sin elegir nada',
    outcome.kind === 'failed' && outcome.reason === 'message-not-found' && cli.result.restoredWith === null && cli.state() === 'prompt',
    json({ outcome, state: cli.state() }));
}
{
  const cli = fakeCli({ items: ITEMS, opens: false });
  const outcome = await rewindMenu.runRewind(cli.io, request(), FAST);
  check('D10 el menu no se abre: no se escribe nada mas que el Esc Esc',
    outcome.kind === 'failed' && outcome.reason === 'menu-not-open' && same(cli.writes, ['\x1b', '\x1b']), json(cli.writes));
}
{
  const cli = fakeCli({ items: ITEMS, quote: 'Otro mensaje cualquiera' });
  const outcome = await rewindMenu.runRewind(cli.io, request(), FAST);
  check('D11 la confirmacion cita otro mensaje: se cierra sin confirmar',
    outcome.kind === 'failed' && cli.result.restoredWith === null && cli.state() === 'prompt', json({ outcome, state: cli.state() }));
}
{
  const cli = fakeCli({ items: ITEMS, torn: true });
  const outcome = await rewindMenu.runRewind(cli.io, request({ restoreCode: false }), FAST);
  check('D12 con redibujos a medias despues de cada tecla, elige igual el mensaje y la opcion correctos',
    outcome.kind === 'done' && cli.result.restoredWith === 'Restore conversation' && cli.result.restoredIndex === 0, json({ outcome, result: cli.result }));
}
{
  const items = [{ text: 'Necesito que revises esto:\n1. uno\n2. dos', code: 'No code changes' }];
  const cli = fakeCli({ items });
  const outcome = await rewindMenu.runRewind(cli.io, request({ firstLine: 'Necesito que revises esto:' }), FAST);
  check('D13 un mensaje de varias lineas se encuentra por su primera linea', outcome.kind === 'done' && cli.result.restoredIndex === 0);
}

{
  const cli = fakeCli({ items: ITEMS, title: 'Restore to the point before you sent this message:' });
  const outcome = await rewindMenu.runRewind(cli.io, request(), FAST);
  check('D14 con el titulo de la 2.1.351 vuelve igual: el mensaje, la opcion y la caja vacia',
    outcome.kind === 'done' && outcome.codeRestored && outcome.editorCleared && cli.result.restoredWith === 'Restore code and conversation' && cli.result.restoredIndex === 0,
    json({ outcome, result: cli.result }));
}
{
  // Un menu que la app no sabe leer, con el cursor en la opcion que deshace archivos.
  const cli = fakeCli({ items: ITEMS, confirmAs: ['   Rewind', '   A screen nobody has seen yet', `   ${M} Undo everything`] });
  const outcome = await rewindMenu.runRewind(cli.io, request(), FAST);
  check('D15 una confirmacion desconocida no queda abierta: el Enter del mensaje siguiente la elegiria',
    outcome.kind === 'failed' && outcome.reason === 'not-confirmed' && cli.state() === 'prompt' && cli.result.restoredWith === null, json({ outcome, state: cli.state() }));
}
{
  // Hito 67: una respuesta con cita son dos pegados, y la caja la dibuja asi (medido con la 2.1.351).
  const items = [{ text: 'Claro\n\n\n\n[In reply to your message]\n> pera verde', code: 'No code changes' }];
  for (const [label, boxAs, cleared] of [
    ['la cita como pegado, detras de lo escrito', 'Claro[Pasted text #2 +3 lines]', true],
    ['lo mismo, cortado por el ancho', 'Claro[Pasted te', true],
    ['otro texto que empieza igual no es ese mensaje: no se borra', 'Claro que no', false],
  ]) {
    const cli = fakeCli({ items, boxAs });
    const outcome = await rewindMenu.runRewind(cli.io, request({ firstLine: 'Claro', restoreCode: false }), FAST);
    check(`D17 ${label}`, outcome.kind === 'done' && outcome.editorCleared === cleared && cli.writes.includes('\x03') === cleared && (cli.editor() === '') === cleared,
      json({ outcome, editor: cli.editor() }));
  }
}
{
  // Lo que dijo el agente tiene una linea "Rewind": con la caja a la vista, no hay menu que cerrar.
  const writes = [];
  const lines = ['\u25cf Las opciones son:', '  Rewind', '  Exit', RULE, `${M} `, RULE, '  auto mode on'];
  let clock = 0;
  const outcome = await rewindMenu.runRewind(
    { write: (data) => { writes.push(data); return true; }, screen: async () => lines, wait: async (ms) => { clock += ms; }, now: () => (clock += 1) },
    request(), FAST);
  check('D16 una linea "Rewind" en la conversacion no es el menu: ningun Esc de mas, que lo abriria',
    outcome.kind === 'failed' && outcome.reason === 'menu-not-open' && same(writes, ['\x1b', '\x1b']), json({ outcome, writes }));
}

// --- I. Volver atras con Codex, con sus pantallas medidas (hito 64) ---------

/*
  Codex 0.172 (§10.26): Esc con la caja vacia muestra un aviso, otro Esc abre
  la conversacion con el ultimo mensaje elegido (en inverso), la flecha a la
  izquierda elige el anterior, Enter vuelve y deja el mensaje en la caja, y
  Ctrl+U la vacia de a una linea. Las pantallas son las medidas; las que no
  se midieron (la caja a medio vaciar, dos mensajes iguales) se arman con las
  medidas cambiando solo esas filas, y lo dice cada caso.
*/
const CX = CODEX_REWIND_SCREENS;
const CX_ESC = '\x1b';
const CX_LEFT = '\x1b[D';
const CX_ENTER = '\r';
const CX_CLEAR = '\x15';
const cxScreen = (screen) => ({ lines: [...screen.lines], inverse: [...screen.inverse] });
/** La misma pantalla con la caja de Codex en `rows` (la marca en la primera) y el pie de la caja con texto. */
function cxWithBox(base, boxLines) {
  const screen = cxScreen(base);
  const marker = screen.lines.findLastIndex((line) => /^\s*›(?:\s|$)/.test(line));
  const footer = screen.lines.findIndex((line, index) => index > marker && /·\s[A-Z]:\\/.test(line));
  const rows = boxLines.length === 0 ? ['› Ask Codex to do anything'] : boxLines.map((line, index) => (index === 0 ? `› ${line}` : `  ${line}`));
  const before = screen.lines.slice(0, marker);
  const after = screen.lines.slice(footer);
  const middle = [...rows, ''];
  // La pantalla no cambia de alto: lo que sobra o falta sale de arriba, como cuando la caja crece.
  const lines = [...before, ...middle, ...after];
  const extra = lines.length - screen.lines.length;
  const fitted = extra > 0 ? lines.slice(extra) : [...Array(-extra).fill(''), ...lines];
  return { lines: fitted, inverse: fitted.map(() => '') };
}
/** Cambia un texto por otro en las lineas y en lo que esta en inverso, columna por columna. */
function cxReplace(base, from, to) {
  const screen = cxScreen(base);
  return {
    lines: screen.lines.map((line) => line.split(from).join(to)),
    inverse: screen.inverse.map((line) => line.split(from).join(to)),
  };
}

/**
 * Un Codex de mentira: un estado por pantalla, y cada tecla lleva a otro (o
 * deja el mismo). Cuenta lo que se le escribio. Con `torn`, la primera lectura
 * despues de cada tecla es una pantalla en blanco, como un redibujo a medias.
 * Con `lag`, las tres primeras despues de una flecha son todavia el mensaje de
 * antes, corrido una fila: lo que se leia con la PC cargada.
 */
function fakeCodex({ states, start, torn = false, lag = false }) {
  let state = start;
  let tearNext = false;
  let late = { reads: 0, screen: null };
  let clock = 0;
  const writes = [];
  const read = () => {
    if (tearNext) {
      tearNext = false;
      const blank = states[state].screen.lines.map(() => '');
      return { lines: blank, inverse: blank };
    }
    if (late.reads > 0) {
      late.reads -= 1;
      return late.screen;
    }
    const screen = states[state].screen;
    return { lines: [...screen.lines], inverse: [...screen.inverse] };
  };
  const io = {
    write(data) {
      writes.push(data);
      tearNext = torn;
      if (lag && data === CX_LEFT) {
        const { lines, inverse } = states[state].screen;
        const box = lines.findLastIndex((line) => /^\s*›(?:\s|$)/.test(line));
        const down = (rows) => ['', ...rows.slice(0, box - 1), ...rows.slice(box)];
        late = { reads: 3, screen: { lines: down(lines), inverse: down(inverse) } };
      }
      // Los Ctrl+U de la caja van juntos: Codex los toma de a uno.
      for (const key of /^\x15+$/.test(data) ? data : [data]) {
        const next = states[state].keys?.[key];
        if (next !== undefined) state = next;
      }
      return true;
    },
    async screen() {
      return read().lines;
    },
    async screenWithInverse() {
      return read();
    },
    async wait(ms) {
      clock += ms;
    },
    now: () => (clock += 1),
  };
  return { io, writes, state: () => state };
}

const cxRequest = (text, over = {}) => ({
  firstLine: text.split('\n')[0],
  occurrence: 1,
  maxSteps: 10,
  restoreCode: false,
  textTruncated: false,
  textsFromHere: [text],
  ...over,
});
const LAST_74 = 'mensaje a 74 columnas para la prueba del ancho';
const PREV_74 = 'mensaje con esc inmediato';
/** La conversacion a 74 columnas: el ultimo y el anterior, que es el primero que se ve. */
function codex74({ rewoundPrev = null, enterTakes = true, opens = true } = {}) {
  return {
    idle: { screen: CX['idle-74-74x35'], keys: { [CX_ESC]: opens ? 'hint' : 'idle' } },
    hint: { screen: CX['esc-hint-74x35'], keys: { [CX_ESC]: 'last' } },
    last: { screen: CX['browse-last-74x35'], keys: { [CX_LEFT]: 'prev', [CX_ENTER]: enterTakes ? 'rewound' : 'last', [CX_ESC]: 'idle' } },
    // El anterior es el de mas arriba que se lista aca: la flecha no lo mueve mas.
    prev: { screen: CX['browse-prev-74x35'], keys: { [CX_LEFT]: 'prev', [CX_ENTER]: 'rewoundPrev', [CX_ESC]: 'idle' } },
    rewound: { screen: CX['rewound-74x35'], keys: { [CX_CLEAR]: 'cleared' } },
    rewoundPrev: { screen: rewoundPrev ?? cxWithBox(CX['rewound-74x35'], [PREV_74]), keys: { [CX_CLEAR]: 'cleared' } },
    cleared: { screen: CX['cleared-74x35'], keys: {} },
  };
}
const CX_FAST = { keyGapMs: 0, stepTimeoutMs: 300, pollMs: 1, settleMs: 60 };
{
  const read = (name) => codexRewind.readCodexRewindScreen(CX[name].lines, CX[name].inverse);
  const expected = {
    'idle-74-74x35': ['normal', '', null],
    'idle-45-45x30': ['normal', '', null],
    'cleared-74x35': ['normal', '', null],
    'cleared-45x30': ['normal', '', null],
    'esc-hint-120x32': ['hint', '', null],
    'esc-hint-74x35': ['hint', '', null],
    'esc-hint-45x30': ['hint', '', null],
    'browse-last-120x32': ['browsing', '', 'segundo de la ronda dos'],
    'browse-first-120x32': ['browsing', '', 'primero de la ronda dos'],
    'browse-last-74x35': ['browsing', '', LAST_74],
    'browse-prev-74x35': ['browsing', '', PREV_74],
    'browse-last-45x30': ['browsing', '', 'mensaje a 45 columnas para la prueba del\nancho'],
    'browse-prev-45x30': ['browsing', '', PREV_74],
    'browse-image-120x32': ['browsing', '', '[Image #1] mensaje con imagen para la captura'],
    'rewound-74x35': ['normal', LAST_74, null],
    'rewound-45x30': ['normal', 'mensaje a 45 columnas para la prueba del\nancho', null],
    'rewound-image-120x32': ['normal', '[Image #1] mensaje con imagen para la captura', null],
  };
  const wrong = Object.entries(expected).filter(([name, [mode, box, selected]]) => {
    const screen = read(name);
    return screen.mode !== mode || screen.box !== box || screen.selected !== selected || screen.whole !== (mode === 'browsing');
  });
  check('I1 las pantallas medidas a 120, 74 y 45 columnas: el momento, la caja y el mensaje elegido (lo que esta en inverso)',
    wrong.length === 0, json(wrong.map(([name]) => ({ name, ...read(name) }))));
  const multi = read('browse-multiline-120x32');
  check('I2 un mensaje de tres lineas: el elegido son las tres, y la caja despues de volver tambien',
    multi.selected === 'linea uno del mensaje de tres\nlinea dos del mensaje de tres\nlinea tres del mensaje de tres' &&
      read('rewound-multiline-120x32').box === multi.selected, json(multi));
  const long = read('browse-long-120x32');
  const longBox = read('rewound-long-120x32').box ?? '';
  check('I3 un mensaje de 1500 caracteres: se ve entero, partido donde cabe, y vuelve entero a la caja',
    long.selected !== null && long.whole && promptKey(long.selected).length > 1200 && promptKey(longBox) === promptKey(long.selected),
    json({ selected: long.selected?.length, box: longBox.length }));
  check('I4 sin nada en inverso fuera de la conversacion abierta',
    ['idle-74-74x35', 'esc-hint-74x35', 'rewound-74x35', 'cleared-74x35'].every((name) => read(name).selected === null));
}
{
  const cli = fakeCodex({ states: codex74(), start: 'idle' });
  const outcome = await codexRewind.runCodexRewind(cli.io, cxRequest(LAST_74), CX_FAST);
  check('I5 el ultimo mensaje a 74 columnas: Esc, Esc, Enter y Ctrl+U, y la caja queda vacia',
    outcome.kind === 'done' && outcome.editorCleared && !outcome.codeRestored && cli.state() === 'cleared' &&
      same(cli.writes, [CX_ESC, CX_ESC, CX_ENTER, CX_CLEAR]), json({ outcome, writes: cli.writes }));
}
{
  const cli = fakeCodex({ states: codex74(), start: 'idle' });
  const outcome = await codexRewind.runCodexRewind(cli.io, cxRequest(PREV_74, { textsFromHere: [PREV_74, LAST_74] }), CX_FAST);
  check('I6 el anterior: una flecha, comprobando que el elegido es ese antes de Enter (la caja con el mensaje, armada)',
    outcome.kind === 'done' && cli.state() === 'cleared' && same(cli.writes, [CX_ESC, CX_ESC, CX_LEFT, CX_ENTER, CX_CLEAR]),
    json({ outcome, writes: cli.writes }));
}
{
  const states = {
    idle: { screen: CX['idle-45-45x30'], keys: { [CX_ESC]: 'hint' } },
    hint: { screen: CX['esc-hint-45x30'], keys: { [CX_ESC]: 'last' } },
    last: { screen: CX['browse-last-45x30'], keys: { [CX_ENTER]: 'rewound', [CX_LEFT]: 'prev', [CX_ESC]: 'idle' } },
    prev: { screen: CX['browse-prev-45x30'], keys: { [CX_ESC]: 'idle' } },
    rewound: { screen: CX['rewound-45x30'], keys: { [CX_CLEAR]: 'cleared' } },
    cleared: { screen: CX['cleared-45x30'], keys: {} },
  };
  const cli = fakeCodex({ states, start: 'idle' });
  const outcome = await codexRewind.runCodexRewind(cli.io, cxRequest('mensaje a 45 columnas para la prueba del ancho'), CX_FAST);
  check('I7 a 45 columnas, el telefono: el mensaje partido en dos lineas es el mismo',
    outcome.kind === 'done' && cli.state() === 'cleared' && same(cli.writes, [CX_ESC, CX_ESC, CX_ENTER, CX_CLEAR]),
    json({ outcome, writes: cli.writes }));
}
{
  const cli = fakeCodex({ states: codex74(), start: 'rewound' });
  const outcome = await codexRewind.runCodexRewind(cli.io, cxRequest(LAST_74), CX_FAST);
  check('I8 con algo escrito en la caja de Codex no se toca nada: ni una tecla',
    outcome.kind === 'failed' && outcome.reason === 'menu-not-open' && cli.writes.length === 0, json({ outcome, writes: cli.writes }));
}
{
  const cli = fakeCodex({ states: codex74(), start: 'idle' });
  const outcome = await codexRewind.runCodexRewind(cli.io, cxRequest('un mensaje que no esta en la conversacion'), CX_FAST);
  check('I9 la pantalla dice otro mensaje: recorre hasta el primero, sale con Esc y no confirma nada',
    outcome.kind === 'failed' && outcome.reason === 'message-not-found' && cli.state() === 'idle' && !cli.writes.includes(CX_ENTER) &&
      same(cli.writes, [CX_ESC, CX_ESC, CX_LEFT, CX_LEFT, CX_ESC]), json({ outcome, writes: cli.writes }));
}
{
  const cli = fakeCodex({ states: codex74(), start: 'hint' });
  const outcome = await codexRewind.runCodexRewind(cli.io, cxRequest(LAST_74), CX_FAST);
  check('I10 con el aviso de un Esc de antes (el de Detener, con "Editar"): alcanza con uno',
    outcome.kind === 'done' && same(cli.writes, [CX_ESC, CX_ENTER, CX_CLEAR]), json({ outcome, writes: cli.writes }));
}
{
  // Dos mensajes iguales: el de arriba se arma con la pantalla medida, cambiando su texto.
  const twin = (name) => cxReplace(CX[name], PREV_74, LAST_74);
  const states = codex74({ rewoundPrev: cxWithBox(CX['rewound-74x35'], [LAST_74]) });
  states.idle.screen = twin('idle-74-74x35');
  states.hint.screen = twin('esc-hint-74x35');
  states.last.screen = twin('browse-last-74x35');
  states.prev.screen = twin('browse-prev-74x35');
  const fixture = codexRewind.readCodexRewindScreen(states.prev.screen.lines, states.prev.screen.inverse);
  check('I11 (control del armado) el de arriba dice lo mismo que el ultimo, elegido', fixture.selected === LAST_74, json(fixture));
  const first = fakeCodex({ states, start: 'idle' });
  const toFirst = await codexRewind.runCodexRewind(first.io, cxRequest(LAST_74, { textsFromHere: [LAST_74, LAST_74] }), CX_FAST);
  const last = fakeCodex({ states, start: 'idle' });
  const toLast = await codexRewind.runCodexRewind(last.io, cxRequest(LAST_74), CX_FAST);
  check('I11 dos mensajes iguales: el segundo contando desde abajo es el de arriba, y el primero es el ultimo',
    toFirst.kind === 'done' && same(first.writes, [CX_ESC, CX_ESC, CX_LEFT, CX_ENTER, CX_CLEAR]) &&
      toLast.kind === 'done' && same(last.writes, [CX_ESC, CX_ESC, CX_ENTER, CX_CLEAR]),
    json({ first: first.writes, last: last.writes }));
}
{
  // Dos que empiezan igual y siguen distinto: la vista medida de uno con dos parrafos, y la misma con otro final.
  const above = 'primer parrafo\n\nsegundo parrafo';
  const states = codex74({ rewoundPrev: cxWithBox(CX['rewound-74x35'], above.split('\n')) });
  states.prev.screen = CX['browse-paragraphs-74x35'];
  states.last.screen = cxReplace(CX['browse-paragraphs-74x35'], 'segundo parrafo', 'otro parrafo');
  const cli = fakeCodex({ states, start: 'idle' });
  const outcome = await codexRewind.runCodexRewind(cli.io, cxRequest(above, { textsFromHere: [above, 'primer parrafo\n\notro parrafo'] }), CX_FAST);
  check('I11 dos que empiezan igual y siguen distinto no son el mismo: se cuentan por el texto entero',
    outcome.kind === 'done' && same(cli.writes, [CX_ESC, CX_ESC, CX_LEFT, CX_ENTER, CX_CLEAR.repeat(5)]), json({ outcome, writes: cli.writes }));
}
{
  const cli = fakeCodex({ states: codex74(), start: 'idle', torn: true });
  const outcome = await codexRewind.runCodexRewind(cli.io, cxRequest(PREV_74, { textsFromHere: [PREV_74, LAST_74] }), CX_FAST);
  check('I12 con un redibujo en blanco despues de cada tecla, llega igual y al mismo mensaje',
    outcome.kind === 'done' && same(cli.writes, [CX_ESC, CX_ESC, CX_LEFT, CX_ENTER, CX_CLEAR]), json({ outcome, writes: cli.writes }));
}
{
  const cli = fakeCodex({ states: codex74({ opens: false }), start: 'idle' });
  const outcome = await codexRewind.runCodexRewind(cli.io, cxRequest(LAST_74), CX_FAST);
  check('I13 Codex no abre nada: tres Esc como mucho, sin Enter',
    outcome.kind === 'failed' && outcome.reason === 'menu-not-open' && same(cli.writes, [CX_ESC, CX_ESC, CX_ESC]), json({ outcome, writes: cli.writes }));
}
{
  const cli = fakeCodex({ states: codex74({ enterTakes: false }), start: 'idle' });
  const outcome = await codexRewind.runCodexRewind(cli.io, cxRequest(LAST_74), CX_FAST);
  check('I14 Enter no vuelve (la conversacion sigue abierta): se sale con Esc y se dice',
    outcome.kind === 'failed' && outcome.reason === 'not-confirmed' && cli.state() === 'idle' && !cli.writes.includes(CX_CLEAR),
    json({ outcome, writes: cli.writes }));
}
{
  // La caja con tres lineas, vaciada con 2n-1 Ctrl+U, como se midio. Las intermedias, armadas.
  const lines = ['linea uno del mensaje de tres', 'linea dos del mensaje de tres', 'linea tres del mensaje de tres'];
  const base = CX['rewound-multiline-120x32'];
  const steps = [
    cxScreen(base),
    cxWithBox(base, [lines[0], lines[1], '']),
    cxWithBox(base, [lines[0], lines[1]]),
    cxWithBox(base, [lines[0], '']),
    cxWithBox(base, [lines[0]]),
    cxWithBox(base, []),
  ];
  const states = {
    browse: { screen: CX['browse-multiline-120x32'], keys: { [CX_ENTER]: 's0', [CX_ESC]: 's5' } },
    hint: { screen: CX['esc-hint-120x32'], keys: { [CX_ESC]: 'browse' } },
  };
  steps.forEach((screen, index) => {
    states[`s${index}`] = { screen, keys: index < steps.length - 1 ? { [CX_CLEAR]: `s${index + 1}` } : {} };
  });
  const sameText = codexRewind.readCodexRewindScreen(steps[1].lines, steps[1].inverse).box ===
    codexRewind.readCodexRewindScreen(steps[2].lines, steps[2].inverse).box;
  check('I15 (control del armado) borrar el salto de linea deja el mismo texto en la caja', sameText);
  const cli = fakeCodex({ states, start: 'hint' });
  const outcome = await codexRewind.runCodexRewind(cli.io, cxRequest(lines.join('\n')), CX_FAST);
  check('I15 tres lineas en la caja: cinco Ctrl+U en una sola escritura, tambien los que solo borran el salto',
    outcome.kind === 'done' && outcome.editorCleared && cli.state() === 's5' && cli.writes.at(-1) === CX_CLEAR.repeat(5) &&
      cli.writes.filter((data) => data.includes(CX_CLEAR)).length === 1, json({ outcome, writes: cli.writes }));
  // La caja tiene una linea mas que el mensaje del hilo (la ruta de un adjunto): una tanda no alcanza.
  const extra = fakeCodex({ states, start: 'hint' });
  const twice = await codexRewind.runCodexRewind(extra.io, cxRequest(lines.slice(0, 2).join('\n'), { textsFromHere: [`${lines[0]} ${lines[1]}\n${lines[2]}`] }), CX_FAST);
  check('I15 con mas lineas en la caja que en el mensaje del hilo, va otra tanda hasta que queda vacia',
    twice.kind === 'done' && twice.editorCleared && extra.state() === 's5' && same(extra.writes.slice(-2), [CX_CLEAR.repeat(3), CX_CLEAR.repeat(3)]),
    json({ twice, writes: extra.writes }));
  // Y si el hilo lo tiene en una sola linea, cada tanda es un Ctrl+U: el que solo borra un salto tambien cuenta.
  const single = fakeCodex({ states, start: 'hint' });
  const byOne = await codexRewind.runCodexRewind(single.io, cxRequest(lines.join(' ')), CX_FAST);
  check('I15 una tanda que solo borra un salto de linea no es una caja que no se vacia',
    byOne.kind === 'done' && byOne.editorCleared && single.state() === 's5' && same(single.writes.slice(-5), Array(5).fill(CX_CLEAR)),
    json({ byOne, writes: single.writes }));
}
{
  const states = codex74();
  states.rewound.keys = {};
  const cli = fakeCodex({ states, start: 'idle' });
  const outcome = await codexRewind.runCodexRewind(cli.io, cxRequest(LAST_74), CX_FAST);
  check('I16 la caja no se vacia: una sola tecla, y vuelve hecho pero sin la caja vacia',
    outcome.kind === 'done' && !outcome.editorCleared && same(cli.writes, [CX_ESC, CX_ESC, CX_ENTER, CX_CLEAR]), json({ outcome, writes: cli.writes }));
}
{
  const compare = (selected, text, { whole = true, truncated = false } = {}) => codexRewind.likeness({ selected, whole }, text, truncated);
  check('I17 se ve una parte: alcanza con que este en el mensaje; entero a la vista, no puede faltar nada de el',
    compare('hola', 'hola mundo', { whole: false }) === 'alike' && compare('hola', 'hola mundo') === 'other' &&
      compare('chau', 'hola mundo', { whole: false }) === 'other');
  const long = 'El arreglo compara el mensaje elegido con el que el hilo tiene en ese lugar, palabra por palabra';
  check('I17 de uno largo puede faltar hasta una de cada diez letras, por lo que Codex no dibuje; de uno corto, ninguna',
    compare(long.replace(' arreglo', ''), long) === 'alike' && compare(long.slice(0, 60), long) === 'other' && compare('uno dos', 'uno dos tres') === 'other');
  check('I18 una imagen en el mensaje: `[Image #1]` en pantalla y no en el hilo, es el mismo, tambien con la etiqueta partida',
    compare('[Image #1] mensaje con imagen para la captura', 'mensaje con imagen para la captura') === 'same' &&
      compare('[Image\n#1] mensaje **con** imagen', 'mensaje con imagen') !== 'other');
  check('I18 recortado en el hilo: alcanza con que empiece igual; sin recortar, tiene que ser igual',
    compare('hola mundo y mas', 'hola mundo', { truncated: true }) === 'same' && compare('hola mundo y mas', 'hola mundo') === 'other');
  check('I18 sin letras a la vista se comparan los simbolos', compare('\u{1F44D}', '\u{1F44D} ') === 'same' &&
    compare('\u{1F44D}', '?!') === 'other' && compare('}', 'codigo {\n}', { whole: false }) === 'alike');
}

/*
  17-12-2026: un mensaje con parrafos o con Markdown (una cita, una lista, una
  tabla), o mas alto que la vista. Las pantallas son las medidas
  (`capturas-67.mjs`), de una conversacion de seis mensajes; lo que se arma, lo
  dice cada caso.
*/
{
  const quoted = (text, quote) => `${text}\n\n[In reply to your message]\n${quote.split('\n').map((line) => (line === '' ? '>' : `> ${line}`)).join('\n')}`;
  const tall = (word) => Array.from({ length: 20 }, (_, i) => `${word} ${i + 1}\n`).join('\n').trimEnd();
  const FIRST = quoted('La primera', tall('renglon'));
  const PARAGRAPHS = 'primer parrafo\n\nsegundo parrafo';
  const MARKDOWN = quoted('Claro', 'Con **negrita** y `codigo`:\n\n1. uno\n2. dos\n\nLee [la guia](https://example.com/una/guia)');
  const TABLE = quoted('Claro', '| Archivo | Que cambia en ese archivo con este arreglo | Riesgo |\n|---|---|---|\n| server/src/agents/codex/rewind.ts | Compara por palabras el mensaje elegido | Bajo |');
  const LAST = quoted('La ultima', tall('linea'));
  const TEXTS = [FIRST, PARAGRAPHS, MARKDOWN, TABLE, '1.', LAST];
  const VIEWS = ['browse-tall-start', 'browse-paragraphs', 'browse-markdown', 'browse-table', 'browse-bare-number', 'browse-tall-end'].map((name) => CX[`${name}-74x35`]);
  const read = (screen) => codexRewind.readCodexRewindScreen(screen.lines, screen.inverse);

  const parts = VIEWS.map((view) => read(view)).map(({ selected, whole }) => [selected?.split('\n')[0], selected?.split('\n').at(-1), whole]);
  check('I19 lo elegido son todas sus filas, con las que estan en blanco en el medio, y se sabe si se ve entero',
    same(parts, [['La primera', 'renglon 12', false], ['primer parrafo', 'segundo parrafo', true], ['Claro', 'Lee la guia', true],
      ['Claro', 'rewind.ts', true], ['', '', true], ['linea 9', 'linea 20', false]]), json(parts));
  const table = TEXTS.map((text) => VIEWS.map((view) => codexRewind.likeness(read(view), text)));
  check('I20 cada vista se parece a su mensaje y a ningun otro: negrita, lista, enlace, tabla partida, "1." y las dos mas altas que la vista',
    table.every((row, text) => row.every((found, view) => (found !== 'other') === (text === view))), json(table));
  // Una palabra mas larga que su columna: Codex la parte en tres renglones, con las otras celdas en medio.
  const name = 'reconoceElMensajeElegidoPorSusPalabras';
  const split = quoted('Claro', `| Funcion | Que hace con el mensaje que se eligio en la pantalla | Riesgo |\n|---|---|---|\n| ${name} | Compara las palabras que se ven con las del hilo | Bajo |`);
  const splitView = read(CX['browse-split-word-74x35']);
  check('I20 una tabla que parte un nombre largo en tres renglones es su mensaje, y con otro nombre no',
    splitView.whole && !(splitView.selected ?? '').includes(name) && codexRewind.likeness(splitView, split) === 'alike' &&
      codexRewind.likeness(splitView, split.replace(name, 'reconoceElMensajeElegidoPorSusLetras')) === 'other', json(splitView.selected));
  // Armado: el corte cae en un renglon en blanco de la cita, que Codex dibuja con su marca y sin inverso.
  const cutAtBlank = cxScreen(CX['browse-tall-start-74x35']);
  cutAtBlank.lines[28] = '  >';
  check('I20 el ultimo renglon a la vista es uno en blanco de la cita: sigue sin verse entero', !read(cutAtBlank).whole);

  const tallBox = read(CX['rewound-tall-74x35']);
  check('I21 la caja con un mensaje largo tapa su pie, y sigue siendo la caja', tallBox.mode === 'normal' && (tallBox.box ?? '').includes('linea 20'), json(tallBox.mode));
  const shortBox = cxScreen(CX['rewound-tall-74x35']);
  shortBox.lines = shortBox.lines.map((line, row) => (row >= 13 && row < 25 ? '' : line));
  shortBox.lines[26] = '› linea 16';
  check('I21 una marca sin pie y sin ocupar media pantalla no es la caja: es un redibujo a medias', read(shortBox).mode === 'other');
  const working = cxScreen(CX['rewound-tall-74x35']);
  working.lines[10] = '• Working (3s • esc to interrupt)';
  check('I21 con la caja alta, el estado del agente se busca encima de ella', read(working).mode === 'other');
  const named = cxScreen(CX['rewound-tall-74x35']);
  named.lines[33] = '  > esc to interrupt';
  check('I21 y lo que dice el mensaje no es el estado del agente', read(named).mode === 'normal');
  check('I21 un mensaje que empieza con "1." no es una opcion de menu', read(CX['rewound-bare-number-74x35']).box === '1.');

  /** La conversacion de seis, desde la caja vacia. Enter lleva a la caja con ese mensaje. */
  const six = () => {
    const states = {
      idle: { screen: CX['idle-74-74x35'], keys: { [CX_ESC]: 'hint' } },
      hint: { screen: CX['esc-hint-74x35'], keys: { [CX_ESC]: 'view5' } },
      cleared: { screen: CX['cleared-74x35'], keys: {} },
    };
    VIEWS.forEach((view, index) => {
      states[`view${index}`] = { screen: view, keys: { [CX_LEFT]: `view${Math.max(0, index - 1)}`, [CX_ENTER]: `box${index}`, [CX_ESC]: 'idle' } };
      const box = index === 5 ? CX['rewound-tall-74x35'] : index === 4 ? CX['rewound-bare-number-74x35'] : cxWithBox(CX['rewound-74x35'], TEXTS[index].split('\n').slice(0, 8));
      states[`box${index}`] = { screen: box, keys: { [CX_CLEAR]: 'cleared' } };
    });
    return states;
  };
  const runs = [];
  for (const lag of [false, true]) {
    for (let index = 0; index < TEXTS.length; index += 1) {
      const cli = fakeCodex({ states: six(), start: 'idle', lag });
      const boxes = [];
      const write = cli.io.write;
      cli.io.write = (data) => {
        const done = write(data);
        if (data === CX_ENTER) boxes.push(cli.state());
        return done;
      };
      const outcome = await codexRewind.runCodexRewind(cli.io, cxRequest(TEXTS[index], { textsFromHere: TEXTS.slice(index) }), CX_FAST);
      runs.push({ lag, index, outcome, boxes, lefts: cli.writes.filter((key) => key === CX_LEFT).length, clear: cli.writes.at(-1).length });
    }
  }
  const right = (run) => run.outcome.kind === 'done' && run.outcome.editorCleared && same(run.boxes, [`box${run.index}`]) &&
    run.lefts === TEXTS.length - 1 - run.index && run.clear === 2 * TEXTS[run.index].split('\n').length - 1;
  check('I22 volver a cada uno de los seis: el que se pidio, y la caja vacia con una tanda de Ctrl+U a su medida',
    runs.filter((run) => !run.lag).length === 6 && runs.filter((run) => !run.lag).every(right), json(runs.filter((run) => !run.lag && !right(run))));
  check('I23 y con lecturas atrasadas, que muestran todavia el paso anterior, tambien',
    runs.filter((run) => run.lag).length === 6 && runs.filter((run) => run.lag).every(right), json(runs.filter((run) => run.lag && !right(run))));

  const wrongPlace = fakeCodex({ states: six(), start: 'idle' });
  const refused = await codexRewind.runCodexRewind(wrongPlace.io, cxRequest(MARKDOWN, { textsFromHere: [MARKDOWN, LAST] }), CX_FAST);
  check('I24 dibujado distinto y fuera del lugar que tiene en el hilo: no se elige',
    refused.kind === 'failed' && refused.reason === 'message-not-found' && !wrongPlace.writes.includes(CX_ENTER), json({ refused, writes: wrongPlace.writes }));

  // Dos mensajes que Codex dibuja igual, con las pantallas de siempre y su texto cambiado.
  const alikePair = async (texts) => {
    const states = codex74({ rewoundPrev: cxWithBox(CX['rewound-74x35'], [texts[0]]) });
    for (const key of ['idle', 'hint', 'last', 'prev']) {
      states[key].screen = cxReplace(cxReplace(states[key].screen, PREV_74, 'si'), LAST_74, 'si');
    }
    const cli = fakeCodex({ states, start: 'idle' });
    const outcome = await codexRewind.runCodexRewind(cli.io, cxRequest(texts[0], { textsFromHere: texts }), CX_FAST);
    return outcome.kind === 'done' && cli.writes.filter((key) => key === CX_LEFT).length === 1;
  };
  check('I25 "si" y "**si**" se ven iguales: se vuelve al de arriba, sea cual sea', (await alikePair(['si', '**si**'])) && (await alikePair(['**si**', 'si'])));
}

/*
  23-12-2026 (§10.27): el pie de Codex. Su linea de estado se parte en varias
  filas, y se puede cambiar con `/statusline`: escribiendo no queda nada que se
  conozca debajo de la caja, y volver atras terminaba en "no se pudo confirmar"
  con el mensaje suelto en la caja de Codex.
*/
{
  const { CODEX_FOOTER_SCREENS: F, CODEX_DIALOG_SCREENS: D } = await import('./fixtures/codex-footer-screens.mjs');
  const read = (screen) => codexRewind.readCodexRewindScreen(screen.lines, screen.lines.map(() => ''));
  const wrong = [];
  const expect = (names, mode, box) => {
    for (const name of names) {
      const [group, state] = name.split('.');
      const screen = read(F[group][state]);
      if (screen.mode !== mode || (box !== undefined && screen.box !== box) || (mode === 'normal' && screen.oddBox !== null)) wrong.push([name, screen.mode, screen.box]);
    }
  };
  expect(['long45.empty', 'long45.plan', 'long45.afterTurn', 'long45.shortcuts', 'low74.empty', 'short74.empty', 'warning45.empty', 'warning45.plan', 'warning45.afterTurn', 'warning74.plan', 'warning74.afterTurn', 'own74.empty', 'own74.plan', 'own74.shortcuts', 'off74.empty', 'off74.plan'], 'normal', '');
  expect(['long45.typed', 'long45.planTyped', 'long45.typedAfterTurn', 'long45.typedOverShortcuts', 'low74.typed', 'short74.typed', 'warning45.typed', 'warning45.planTyped', 'warning74.planTyped', 'warning74.typedAfterTurn', 'own74.planTyped', 'off74.typed', 'off74.planTyped'], 'normal', 'hola que tal');
  expect(['long45.typedLines'], 'normal', 'primera linea\n\ntercera linea, despues de una en blanco');
  expect(['long45.typedLikeFooter'], 'normal', 'mira el archivo a  C:\\carpeta\\b.txt y dime');
  expect(['long45.escHint', 'own74.escHint', 'off74.escHint'], 'hint', '');
  expect(['long45.browsing', 'own74.browsing', 'off74.browsing', 'cases110.browsing'], 'browsing', '');
  expect(['long45.working', 'long45.workingTyped', 'warning45.working', 'own74.working', 'own74.workingTyped', 'off74.workingTyped'], 'other');
  expect(['long45.typedTall', 'low74.typedTall', 'short74.typedTall', 'own74.typedTall', 'off74.typedTall'], 'normal');
  check('I26 el pie de Codex partido en filas, con un aviso, en plan o apagado: el momento y la caja, sin una fila del pie en ella', wrong.length === 0, json(wrong));
  check('I26 con una linea de estado propia no se sabe que es la caja, y se dice lo que se ve en ella',
    ['typed', 'typedLines', 'bigPaste'].every((state) => read(F.own74[state]).mode === 'other') && read(F.own74.typed).oddBox === 'hola que tal' &&
      read(F.own74.typedLines).oddBox === 'primera linea\n\ntercera linea, despues de una en blanco');
  check('I26 trabajando, con un menu o sin nada aparte de la caja, no se dice nada',
    read(F.own74.workingTyped).oddBox === null && read(D.inline74.statusline).oddBox === null && read({ lines: ['› uno', '  dos', '  tres', ...Array(9).fill('')] }).oddBox === null);

  check('I26 un dialogo centrado, con la caja a la vista detras: no es momento de volver atras',
    ['floating90', 'floating120', 'low120'].every((group) => read(D[group].fullaccess).mode === 'other' && read(D[group].fullaccess).oddBox === null));

  /** La misma conversacion de siempre, con la linea de estado que se midio en `own74`. */
  const own = (screen) => ({ lines: screen.lines.map((line) => (/·\s[A-Z]:\\/.test(line) ? '  GPT-6-Luna default fast · Context 100% left' : line)), inverse: [...screen.inverse] });
  const states = (over = {}) => {
    const all = codex74(over);
    for (const state of Object.values(all)) state.screen = own(state.screen);
    return all;
  };
  check('I27 (control del armado) debajo de la caja con el mensaje no queda nada que se conozca',
    read(states().rewound.screen).mode === 'other' && read(states().rewound.screen).oddBox === LAST_74, json(read(states().rewound.screen)));
  const cli = fakeCodex({ states: states(), start: 'idle' });
  const outcome = await codexRewind.runCodexRewind(cli.io, cxRequest(LAST_74), CX_FAST);
  check('I27 volver con una linea de estado propia: la caja tiene el mensaje que se eligio, y se vacia',
    outcome.kind === 'done' && outcome.editorCleared && cli.state() === 'cleared' && same(cli.writes, [CX_ESC, CX_ESC, CX_ENTER, CX_CLEAR]), json({ outcome, writes: cli.writes }));
  const other = states();
  other.rewound = { screen: own(cxWithBox(CX['rewound-74x35'], ['Do you want to continue?'])), keys: { [CX_CLEAR]: 'cleared' } };
  const strange = fakeCodex({ states: other, start: 'idle' });
  const unsure = await codexRewind.runCodexRewind(strange.io, cxRequest(LAST_74), CX_FAST);
  check('I27 si lo que se ve no es ese mensaje, no se da por hecho ni se toca nada mas',
    unsure.kind === 'failed' && unsure.reason === 'not-confirmed' && !strange.writes.includes(CX_CLEAR), json({ unsure, writes: strange.writes }));
  // La caja a medio vaciar: de tres lineas quedo la primera, que ya no es el mensaje entero.
  const THREE = 'uno\ndos\ntres';
  const half = states();
  half.last.screen = own(cxReplace(CX['browse-last-74x35'], LAST_74, 'uno dos tres'));
  half.rewound = { screen: own(cxWithBox(CX['rewound-74x35'], THREE.split('\n'))), keys: { [CX_CLEAR]: 'left' } };
  half.left = { screen: own(cxWithBox(CX['rewound-74x35'], ['uno'])), keys: {} };
  const slow = fakeCodex({ states: half, start: 'idle' });
  const write = slow.io.write;
  slow.io.write = (data) => {
    // La primera tanda deja una linea; la segunda, la vacia.
    if (data.includes(CX_CLEAR) && slow.state() === 'left') half.left.keys = { [CX_CLEAR]: 'cleared' };
    return write(data);
  };
  const cleared = await codexRewind.runCodexRewind(slow.io, cxRequest(THREE), CX_FAST);
  check('I27 una tanda que deja una parte corta del mensaje sigue siendo la caja: va otra, y queda vacia',
    cleared.kind === 'done' && cleared.editorCleared && slow.state() === 'cleared' && slow.writes.filter((data) => data.includes(CX_CLEAR)).length === 2,
    json({ cleared, writes: slow.writes, state: slow.state() }));
}

// --- J. El cableado de volver atras con Codex (hito 64), contra el fuente -----
// El registro y el socket cargan node-pty: lo que no se puede correr aca se mira en el codigo.

{
  const { readFile } = await import('node:fs/promises');
  const source = (file) => readFile(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const registrySource = await source('terminal-registry.ts');
  const socketSource = await source('terminal-socket.ts');
  const watch = registrySource.slice(registrySource.indexOf('watchScreen('));
  check('J1 la pantalla que se le presta al conductor reenvia lo que esta en inverso',
    /splitByInverse: \(\) => \{[^}]*screen\.splitByInverse/.test(watch));
  const rewindJob = socketSource.slice(socketSource.indexOf('const rewindAndPrefill'), socketSource.indexOf('const waitForIdle'));
  check('J2 el socket le pasa al conductor el inverso, el mensaje y los que vienen despues, y si estaba recortado',
    rewindJob.includes('screenWithInverse:') && rewindJob.includes('textTruncated: target.truncated') &&
      rewindJob.includes('textsFromHere: target.textsFromHere'));
  check('J3 despues de volver, el hilo mira otra vez: Codex sigue en una pagina nueva',
    /conversations\.withdraw\(terminalId, eventId\);\s*\/\/[^\n]*\n\s*await conversations\.lookAgain\(terminalId\);/.test(rewindJob));
  const editCase = socketSource.slice(socketSource.indexOf("case 'agent.editSent'"), socketSource.indexOf("case 'resize'"));
  check('J4 "Editar" con Codex: con su capacidad, solo el ultimo mensaje, detiene, espera a que quede libre y vuelve con el motivo de Detener',
    editCase.includes('capabilities.editSentByRewind === true') && editCase.includes('target.textsFromHere.length !== 1') &&
      editCase.includes('interruptAgent(') && editCase.includes('waitForIdle(') &&
      editCase.includes("prefillReason: 'stopped-early'") && editCase.includes('restoreCode: false'));
}

// --- E. La pantalla emulada --------------------------------------------------

{
  const screen = createPtyScreen(60, 6, '\x1b[2J\x1b[2;4H\u276f\x1b[1Chola\x1b[3;4HRestore\x1b[1Cthe\x1b[1Ccode');
  const lines = await screen.lines();
  screen.feed('\x1b[2;4H \x1b[3;4H\u276f');
  const after = await screen.lines();
  screen.dispose();
  check('E1 el cursor movido con ESC[nC se lee como espacio', lines[1] === '   \u276f hola' && lines[2] === '   Restore the code', json(lines));
  check('E2 lo que llega despues se aplica antes de leer', after[2].startsWith('   \u276f'), json(after));
}
{
  // Hito 64: lo que esta en video inverso, en su columna, de la misma lectura (Codex marca asi el elegido).
  const screen = createPtyScreen(30, 4, '\x1b[2J\x1b[1;1H\u203a \x1b[7mhola mundo\x1b[27m\x1b[2;3H\x1b[7m\u65e5\u672c\x1b[27m fin\x1b[3;1Hnada');
  const split = await screen.splitByInverse();
  screen.dispose();
  check('E3 el inverso: solo lo marcado, en su columna, los anchos una vez, y las lineas como siempre',
    split.lines[0] === '\u203a hola mundo' && split.inverse[0] === '  hola mundo' && split.inverse[1] === '  \u65e5\u672c' &&
      split.lines[1] === '  \u65e5\u672c fin' && split.inverse[2] === '' && split.lines[2] === 'nada', json(split));
}

// --- F. Lo que se le pide al menu, del hilo ----------------------------------

{
  const event = (eventId, role, parts) => ({ eventId, role, at: 0, parts, model: null, usage: null, effort: null, durationMs: null, queued: false });
  const text = (value, truncated = false) => ({ kind: 'text', text: value, truncated });
  const events = [
    event('u1', 'user', [text('sigue')]),
    event('a1', 'assistant', [text('ok')]),
    event('u2', 'user', [text('Haz esto:\nlinea dos', true)]),
    event('r1', 'user', [{ kind: 'tool-result', toolUseId: 't', text: 'x', isError: false, truncated: false, imageCount: 0 }]),
    event('u3', 'user', [text('sigue')]),
  ];
  const target = rewindTargetFrom(events, 'u1');
  check('F1 la primera linea, cuantas iguales hay hasta el final y cuantos mensajes',
    target !== null && target.firstLine === 'sigue' && target.occurrence === 2 && target.textsFromHere.length === 3, json(target));
  const long = rewindTargetFrom(events, 'u2');
  check('F2 un texto recortado se marca, para leerlo entero', long?.truncated === true && long.firstLine === 'Haz esto:', json(long));
  check('F3 un resultado de herramienta no es un mensaje', rewindTargetFrom(events, 'r1') === null && rewindTargetFrom(events, 'a1') === null);
  check('F4 la web ofrece volver solo en los mensajes del usuario',
    rewindUi.isPromptEvent(events[0]) && !rewindUi.isPromptEvent(events[1]) && !rewindUi.isPromptEvent(events[3]));
  const calls = [
    event('c1', 'assistant', [{ kind: 'tool-call', toolUseId: '1', name: 'Write', input: JSON.stringify({ file_path: 'D:\\Mi App\\src\\a.ts', content: 'x' }), truncated: false }]),
    event('c2', 'assistant', [{ kind: 'tool-call', toolUseId: '2', name: 'Edit', input: '{"file_path":"D:\\\\Mi App\\\\notas.md","old_string":"muy larg', truncated: true }]),
    event('c3', 'assistant', [{ kind: 'tool-call', toolUseId: '3', name: 'Read', input: JSON.stringify({ file_path: 'D:\\Mi App\\leido.md' }), truncated: false }]),
    event('c4', 'assistant', [{ kind: 'tool-call', toolUseId: '4', name: 'Write', input: JSON.stringify({ file_path: 'D:\\Mi App\\src\\a.ts', content: 'y' }), truncated: false }]),
    event('c5', 'assistant', [{ kind: 'tool-call', toolUseId: '5', name: 'Edit', input: JSON.stringify({ file_path: 'C:\\fuera\\b.ts' }), truncated: false }]),
  ];
  const files = rewindUi.changedFilesAfter([...events.slice(0, 1), ...calls], 'u1', 'D:\\Mi App');
  check('F5 los archivos tocados desde ahi: relativos al proyecto, sin repetir, sin los leidos, y aunque la entrada llegue recortada',
    same(files, ['src\\a.ts', 'notas.md', 'C:\\fuera\\b.ts']), json(files));
  check('F7 el texto de cada mensaje desde ahi, y como se compara (hito 64)',
    same(target.textsFromHere, ['sigue', 'Haz esto:\nlinea dos', 'sigue']) && promptKey('[Image #1] hola  mundo\n') === 'holamundo', json(target));
  const patches = [
    event('p1', 'assistant', [{ kind: 'tool-call', toolUseId: 'p1', name: 'apply_patch', truncated: false,
      input: '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** Add File: docs/nuevo.md\n+hola\n*** Delete File: viejo.txt\n*** Update File: src/b.ts\n*** Move to: src/c.ts\n*** End Patch' }]),
    event('p2', 'assistant', [{ kind: 'tool-call', toolUseId: 'p2', name: 'apply_patch', truncated: false,
      input: JSON.stringify({ input: '*** Begin Patch\n*** Update File: D:\\Mi App\\src\\d.ts\n*** End Patch' }, null, 2) }]),
    event('p3', 'assistant', [{ kind: 'tool-call', toolUseId: 'p3', name: 'apply_patch', truncated: true,
      input: '{\n  "input": "*** Begin Patch\\n*** Add File: recortado.md\\n+muy larg' }]),
    event('p4', 'assistant', [{ kind: 'tool-call', toolUseId: 'p4', name: 'shell_command', truncated: false, input: '{"command":"echo hola > fuera.md"}' }]),
  ];
  const patched = rewindUi.changedFilesAfter([events[0], ...patches], 'u1', 'D:\\Mi App');
  check('F8 Codex (hito 64): las rutas de sus apply_patch, en crudo, en JSON y recortado; la consola no',
    same(patched, ['src/a.ts', 'docs/nuevo.md', 'viejo.txt', 'src/b.ts', 'src/c.ts', 'src\\d.ts', 'recortado.md']), json(patched));
  check('F6 la cita del dialogo: las primeras lineas, con \u2026 si sigue',
    rewindUi.rewindPreview(event('p', 'user', [text('a\nb\nc')]), 2) === 'a\nb\u2026' && rewindUi.rewindPreview(event('p', 'user', [text('corto')])) === 'corto');

  // "Responder" (hito 67, §6.42): lo escrito va primero, y es lo que el menu de la CLI muestra y el dialogo cita.
  const { cleanUserText } = await import('../src/agents/claude-code/jsonl-events.ts');
  const { withReplyQuote } = await import('@agent-workbench/shared');
  const written = cleanUserText('Claro\n\n<pasted_content id="f3e3">\n\n\n[In reply to your message]\n> Hola\n</pasted_content id="f3e3">\n');
  const reply = rewindTargetFrom([event('r', 'user', [text(written)])], 'r');
  check('F9 volver a una respuesta: se la busca por lo escrito, no por la cita', reply?.firstLine === 'Claro' && reply.occurrence === 1, json(reply));
  check('F10 el dialogo cita lo escrito, sin la cita ni su marca', rewindUi.rewindPreview(event('p', 'user', [text(written)])) === 'Claro');
  check('F11 sin nada escrito (solo una imagen), lo citado', rewindUi.rewindPreview(event('p', 'user', [text(withReplyQuote('', 'Hola'))])) === 'Hola');
}

// --- G. El hub: lo escondido sobrevive a dejar de mirar ----------------------

{
  const cwd = path.join(root, 'proyecto');
  await mkdir(cwd, { recursive: true });
  const sessionId = '3b1f6c2e-0000-4000-8000-000000000044';
  const file = sessionFilePath(cwd, sessionId);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, jsonl([user('p1', null, 'hola'), assistant('a1', 'p1', 'que tal'), turnEnd('d1', 'a1'), user('x', 'd1', 'me equivoque')]));

  const variants = new ModelVariantRegistry();
  const adapter = {
    id: 'claude-code',
    capabilities: { ...shared.NO_CAPABILITIES, sessionIdAtLaunch: true, rewind: true },
    status: null,
    history: { follow: (target) => new ClaudeCodeSessionFollower(target.cwd, target.sessionId, variants), plans: null, followPollMs: null },
  };
  const agents = { get: (id) => (id === 'claude-code' ? { adapter, location: null } : null) };
  const registry = new EventEmitter();
  registry.get = (terminalId) =>
    terminalId === 't'
      ? { terminalId: 't', kind: 'agent', agent: 'claude-code', cwd, sessionId, label: '', resumed: false, createdAt: 0, alive: true, exitCode: null, sleeping: false }
      : null;
  registry.launchedAtOf = () => T0;
  const hub = new ConversationHub(registry, agents);
  const resets = [];
  hub.on('reset', (terminalId) => resets.push(terminalId));

  const ids = (snapshot) => snapshot.events.map((event) => event.eventId);
  const first = await hub.subscribe('t');
  check('G1 antes de retirar, el hilo tiene el mensaje', ids(first).includes('x'), json(ids(first)));
  const target = hub.rewindTarget('t', 'p1');
  check('G2 lo que el menu necesita sale del hilo', target?.firstLine === 'hola' && target.occurrence === 1 && target.textsFromHere.length === 2, json(target));
  hub.withdraw('t', 'x');
  check('G3 retirar avisa un reinicio y el hilo deja de tenerlo', same(resets, ['t']) && !ids(hub.getSnapshot('t')).includes('x'));
  hub.unsubscribe('t');
  const again = await hub.subscribe('t');
  check('G4 se dejo de mirar y se volvio: sigue escondido', !ids(again).includes('x'), json(ids(again)));
  await appendFile(file, jsonl([user('y', 'd1', 'ahora si'), assistant('a2', 'y', 'bien')]));
  hub.onHistoryChanged('claude-code', file);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const after = hub.getSnapshot('t');
  check('G5 la CLI escribe el corregido: queda el, y el retirado sigue afuera', same(ids(after), ['p1', 'a1', 'y', 'a2']), json(ids(after)));
  hub.unsubscribe('t');
  const fresh = await hub.subscribe('t');
  check('G6 con la rama nueva escrita, volver a mirar no esconde nada de mas', same(ids(fresh), ['p1', 'a1', 'y', 'a2']), json(ids(fresh)));

  // El mensaje se escondio antes de que el seguidor lo leyera: queda pendiente y se aplica al leerlo.
  const resetsBefore = resets.length;
  await appendFile(file, jsonl([user('z', 'a2', 'otro equivocado', 20)]));
  hub.withdraw('t', 'z');
  await new Promise((resolve) => setTimeout(resolve, 400));
  const late = hub.getSnapshot('t');
  check('G7 retirar un mensaje que el seguidor todavia no leyo: lo esconde en cuanto lo lee',
    !ids(late).includes('z') && resets.length > resetsBefore, json({ ids: ids(late), resets: resets.length - resetsBefore }));
  hub.disposeAll();
}

// --- H. La lista que sigue sola -----------------------------------------------

{
  const press = (value, caret = value.length) => {
    const change = continueList(value, caret, caret);
    if (change === null) return null;
    return { value: value.slice(0, change.from) + change.text + value.slice(change.to), caret: change.caret };
  };
  check('H1 1. sigue con 2.', same(press('1. primero'), { value: '1. primero\n2. ', caret: 14 }));
  check('H2 con parentesis', press('3) tercero')?.value === '3) tercero\n4) ');
  check('H3 letras con parentesis, en minuscula y en mayuscula', press('a) uno')?.value === 'a) uno\nb) ' && press('C) tres')?.value === 'C) tres\nD) ');
  check('H4 despues de la z no sigue', press('z) ultima') === null);
  check('H5 viñetas - y *, con su sangria', press('  - uno')?.value === '  - uno\n  - ' && press('* dos')?.value === '* dos\n* ');
  check('H6 un item vacio termina la lista', same(press('1. uno\n2. '), { value: '1. uno\n', caret: 7 }));
  check('H7 sin lista, el salto de siempre', press('hola') === null);
  check('H8 un año o un decimal no son listas', press('2024. fue un buen año') === null && press('1.5 litros') === null);
  check('H9 letras con punto no (A. Perez)', press('A. Perez') === null);
  check('H10 el cursor dentro del marcador: el salto de siempre', press('12. algo', 1) === null);
  check('H11 con texto seleccionado: el salto de siempre', continueList('1. hola', 3, 5) === null);
  check('H12 en medio del texto lo parte en dos items', press('1. hola mundo', 7)?.value === '1. hola\n2.  mundo');
  check('H13 renumera los que siguen', press('1. uno\n2. dos\n3. tres', 6)?.value === '1. uno\n2. \n3. dos\n4. tres');
  check('H14 no renumera otra lista ni otra sangria',
    press('1. uno\n  1. sub\n2. dos', 6)?.value === '1. uno\n2. \n  1. sub\n2. dos');
  check('H15 la viñeta de punto conserva tabuladores y termina en un item vacio',
    press('\t• uno')?.value === '\t• uno\n\t• ' && press('\t• uno\n\t• ')?.value === '\t• uno\n');
}

console.log(failures === 0 ? '\nTODO OK' : `\n${failures} FALLO(S)`);
process.exit(failures === 0 ? 0 : 1);
