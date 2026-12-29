/**
 * Lo que significa cada paso del transcript de Antigravity CLI para la
 * conversacion.
 *
 * La CLI escribe `brain/<id>/.system_generated/logs/transcript_full.jsonl`, un
 * paso por linea: `step_index` (numero, con saltos), `source`, `type`,
 * `status`, `created_at`, `content`, `thinking` y `tool_calls`. Es el
 * `JsonlLineSink` de `JsonlFollower`: la lectura por offset es de alla.
 *
 * Tres decisiones que no son evidentes (hito 27, §6 y A3 de la especificacion):
 *
 *  - **El resultado de una herramienta se casa por orden, no por id.** El paso
 *    del resultado no nombra la llamada, y su `type` no sirve: la 1.2.2 escribe
 *    `GENERIC` para cuatro herramientas distintas. Un paso `MODEL` que no es de
 *    planificacion es el resultado de la llamada pendiente mas vieja **del
 *    ultimo paso de planificacion anterior a el**. En cuanto llega otro paso de
 *    planificacion, las llamadas que quedaron sin resultado se cierran asi, sin
 *    resultado: medido, una corrida escribio los pasos `0,1,2,3,4,5,7`, con la
 *    llamada del 5 sin resultado y otra llamada en el 7; con una cola unica, el
 *    resultado del 7 se habria pegado a la llamada del 5.
 *  - **El error de un comando no esta en el estado.** Un comando que sale con
 *    codigo 1 queda `DONE`/`GENERIC`; lo dicen el texto, con
 *    `The command exited with code 1.`, y desde la 1.6.1 tambien el `exit_code`
 *    del registro, que es el que manda (medido, §12.21).
 *  - **El razonamiento se descarta al armar**, aunque la 1.2.2 si lo escriba con
 *    texto: la misma regla que CLAUDE.md 4.9 para Claude Code. Un paso que solo
 *    razono no deja tarjeta.
 *
 * Lo desconocido se ignora en silencio: otra `source`, otro `type` sin llamada
 * pendiente, una linea sin `step_index`.
 */

import {
  asRecord,
  MAX_SUBAGENT_DESCRIPTION,
  type ConversationEvent,
  type ConversationPart,
  type ConversationRole,
  type ConversationSubagent,
} from '@agent-workbench/shared';
import { pastedImageMediaType } from '../../paste-paths.js';
import type { PartsUpdate } from '../adapter.js';
import type { EventLookup, JsonlLineSink } from '../jsonl-follower.js';
import { cut, TRANSPORT_LIMITS, type EventLimits } from '../transport-limits.js';
import { parseSettingsChange, splitModelLabel } from './model-label.js';
import type { AntigravityImageTarget } from './session-image.js';
import { afterSpoken, voiceTurn } from './voice-turn.js';

// ---------------------------------------------------------------------------
// Funciones puras
// ---------------------------------------------------------------------------

export interface UnwrappedUserInput {
  /** Lo que escribio o dijo el usuario, sin los bloques que agrega la CLI. */
  text: string;
  /** En una charla, lo que la voz ya empezo a contestar: la respuesta lo sigue (§12.22). */
  spoken: string | null;
  /** El contenido de cada `USER_SETTINGS_CHANGE`, en orden. */
  settingsChanges: string[];
}

/** Cuanto del texto de un error viaja al hilo: lo mismo que con las demas CLIs. */
const NOTICE_DETAIL_MAX_CHARS = 300;

const REQUEST_OPEN = '<USER_REQUEST>';
const REQUEST_CLOSE = '</USER_REQUEST>';

/**
 * `/compact`, que la CLI anota como un `USER_INPUT` mas (medido con la 1.4.3 el
 * 20-10-2026, §12.15). Es la orden a la CLI, no un mensaje al modelo: en el
 * hilo va el aviso de su paso `CHECKPOINT`.
 */
const COMPACT_COMMAND = /^\/compact(?:\s|$)/;

export const ATTACHED_IMAGE_LINE = /^Attached image:\s+"([^"]+)"$/;

/** Extrae las rutas de imagenes pegadas desde el texto del mensaje. */
export function pastedImagePaths(text: string): string[] {
  const paths: string[] = [];
  for (const line of text.split('\n')) {
    const match = ATTACHED_IMAGE_LINE.exec(line.trim());
    const target = match?.[1];
    if (target !== undefined && pastedImageMediaType(target) !== null) paths.push(target);
  }
  return paths;
}

/** Devuelve el texto sin las lineas de boilerplate de imagenes pegadas. */
export function withoutPastedImageLines(text: string): string {
  return text
    .split('\n')
    .filter((line) => !ATTACHED_IMAGE_LINE.test(line.trim()))
    .join('\n');
}

function blockPattern(name: string): RegExp {
  return new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'g');
}

/**
 * El mensaje del usuario de un paso `USER_INPUT`.
 *
 * La CLI envuelve lo tecleado en `<USER_REQUEST>` y le agrega
 * `<ADDITIONAL_METADATA>` (la hora) y, si cambio el modelo,
 * `<USER_SETTINGS_CHANGE>`. **No es una purga de etiquetas** (misma regla que
 * CLAUDE.md 4.12): se quitan esos tres nombres y ninguno mas, y un usuario que
 * pega HTML ve su HTML.
 *
 * Los avisos de cambio se buscan **despues** del pedido: un usuario que pega
 * un `<USER_SETTINGS_CHANGE>` adentro de su mensaje no cambia el modelo que
 * muestra el hilo.
 *
 * Un pedido hecho hablando trae la charla en vez del mensaje: `voiceTurn`.
 */
export function unwrapUserInput(content: string): UnwrappedUserInput {
  const open = content.indexOf(REQUEST_OPEN);
  const close = open === -1 ? -1 : content.indexOf(REQUEST_CLOSE, open + REQUEST_OPEN.length);

  let text: string;
  let rest: string;
  if (open !== -1 && close !== -1) {
    text = content.slice(open + REQUEST_OPEN.length, close).trim();
    rest = content.slice(close + REQUEST_CLOSE.length);
  } else {
    text = content
      .replace(blockPattern('ADDITIONAL_METADATA'), '')
      .replace(blockPattern('USER_SETTINGS_CHANGE'), '')
      .trim();
    rest = content;
  }

  const settingsChanges: string[] = [];
  for (const match of rest.matchAll(blockPattern('USER_SETTINGS_CHANGE'))) {
    settingsChanges.push((match[1] ?? '').trim());
  }
  const turn = voiceTurn(text);
  return { text: turn?.text ?? text, spoken: turn?.spoken ?? null, settingsChanges };
}

const STEP_HEADER_LINE = /^(?:Created At|Completed At): [^\n]*(?:\r?\n|$)/;

/**
 * El texto de un resultado sin la cabecera de horas que le pone la CLI
 * (`Created At: …` y `Completed At: …`, hasta dos lineas) ni el blanco que
 * queda despues. Nada mas.
 */
export function stripStepHeader(content: string): string {
  let text = content;
  for (let i = 0; i < 2; i += 1) {
    const match = STEP_HEADER_LINE.exec(text);
    if (match === null) break;
    text = text.slice(match[0].length);
  }
  return text.trimStart();
}

/** Los estados de un paso que dicen, por si solos, que no termino bien. */
const FAILED_STATUSES: readonly string[] = ['ERROR', 'CANCELED', 'INTERRUPTED', 'HALTED'];

/** Hasta la 1.5, `The command exited…`; desde la 1.6.1, `Command exited…` (§12.21). */
const FAILED_COMMAND = /^(?:The command|Command) exited with code (-?\d+)\./;

/**
 * true si un resultado es un error.
 *
 * Por el estado del paso o, para un comando, por su codigo de salida: un
 * `exit 3` queda `DONE`. El codigo es el del registro si lo trae; si no, el del
 * texto, que va ya sin cabecera. `RUNNING` (una tarea en segundo plano) no es un
 * error.
 */
export function isFailedResult(status: string, text: string, exitCode: number | null = null): boolean {
  if (FAILED_STATUSES.includes(status)) return true;
  if (exitCode !== null) return exitCode !== 0;
  const match = FAILED_COMMAND.exec(text);
  return match !== null && Number(match[1]) !== 0;
}

const JSON_LIKE = /^(?:["{[\d-]|true\b|false\b|null\b)/;

/** El valor de un string doble-codificado, o el string tal cual si no parsea. */
function decodeMaybeJson(value: unknown): unknown {
  if (typeof value !== 'string' || !JSON_LIKE.test(value)) return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

/**
 * Un paso de `transcript.jsonl` con la forma del de `transcript_full.jsonl`.
 *
 * El compacto escribe cada argumento de herramienta como JSON dentro de un
 * string (`"CommandLine":"\"dir\""`, `"WaitMsBeforeAsync":"5000"`); el completo
 * los trae como JSON de verdad. Solo se usa si el completo no existe. Devuelve
 * un objeto nuevo: el registro original no se toca.
 */
export function decodeCompactStep(record: Record<string, unknown>): Record<string, unknown> {
  const rawCalls = decodeMaybeJson(record['tool_calls']);
  if (!Array.isArray(rawCalls)) return record;

  const calls = rawCalls.map((item: unknown) => {
    const call = asRecord(decodeMaybeJson(item));
    if (call === null) return item;
    const args = asRecord(decodeMaybeJson(call['args']));
    if (args === null) return call;
    const decoded: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(args)) decoded[key] = decodeMaybeJson(value);
    return { ...call, args: decoded };
  });
  return { ...record, tool_calls: calls };
}

// ---------------------------------------------------------------------------
// El sink
// ---------------------------------------------------------------------------

/** Lo que dejo un paso la primera vez, para cuando la CLI lo reescribe. */
type StepMemo =
  | { kind: 'user' }
  | { kind: 'planner' }
  | { kind: 'failure' }
  /**
   * `toolUseId` null: un paso de resultado que no tenia llamada con la que
   * casarse. `visible` false: la llamada no se dibujo, y su resultado tampoco.
   */
  | { kind: 'result'; toolUseId: string | null; visible: boolean };

interface PendingCall {
  toolUseId: string;
  name?: string;
  /** Epoch ms del paso que la pidio; 0 si no traia hora. */
  at: number;
  /** false si la llamada no tenia nombre y no se dibujo: su resultado tampoco. */
  visible: boolean;
}

export interface TranscriptMapperOptions {
  /** true si se lee `transcript.jsonl` (argumentos doble-codificados). */
  compact?: boolean;
  /** Hito 28, `FollowOptions`: los topes de cada parte. Ausente: `TRANSPORT_LIMITS`. */
  limits?: EventLimits;
}

/** Un aviso del hilo: del lado del agente, sin modelo, y no cuenta como respuesta. */
function noticeEvent(eventId: string, at: number, part: ConversationPart): ConversationEvent {
  return {
    eventId,
    role: 'assistant',
    at,
    parts: [part],
    model: null,
    usage: null,
    effort: null,
    durationMs: null,
    queued: false,
  };
}

export class TranscriptMapper implements JsonlLineSink {
  private readonly compact: boolean;
  private readonly limits: EventLimits;
  private readonly steps = new Map<number, StepMemo>();
  /** El ultimo paso de planificacion visto, y sus llamadas sin resultado. */
  private plannerStep: number | null = null;
  private pending: PendingCall[] = [];
  /** Llamadas del ultimo paso de planificacion, visibles o no, por id. */
  private plannerCalls = new Map<string, PendingCall>();
  /** Ids de llamada que ya tienen resultado. */
  private readonly answered = new Set<string>();
  private model: string | null = null;
  private effort: string | null = null;
  private assistantCount = 0;
  /** El ultimo paso `CHECKPOINT`: una compactacion (§12.15). */
  private checkpointStep: number | null = null;
  /** El primer intento fallido de la tanda que sigue sin respuesta: es el paso de su aviso (§12.21). */
  private failureStep: number | null = null;
  /** Lo que la voz ya dijo, hasta el paso de planificacion que lo sigue (§12.22). */
  private spoken: string | null = null;
  /** Por paso de planificacion, lo dicho que va delante de su texto: si se reescribe, lo conserva. */
  private readonly spokenBefore = new Map<number, string>();
  private partUpdates = new Map<string, ConversationPart[]>();

  /** Imagenes registradas por eventId para ser cargadas bajo demanda. */
  private readonly imageTargets = new Map<string, AntigravityImageTarget>();

  /** Tokens observados en el ultimo PLANNER_RESPONSE. */
  private lastRequestTokens = 0;
  private lastOutputTokens = 0;
  private tokensSeen = false;
  private tokensDirty = false;

  /** Documentos Markdown nombrados o escritos en la sesion. */
  private readonly planFiles = new Set<string>();

  /** Subagentes en ejecucion lanzados por `invoke_subagent`. */
  private readonly subagents = new Map<string, ConversationSubagent>();

  /** Mayor `step_index` visto en la rama activa: si un `USER_INPUT` llega debajo, hubo rewind (§12.25). */
  private highestStep = -1;
  /** Referencia directa a los eventos emitidos por `step_index`, para ocultarlos si un rewind descarta su rama. */
  private readonly emitted = new Map<number, ConversationEvent>();
  /** true si una linea de esta lectura descarto pasos previos por un rewind. */
  private rewoundFlag = false;

  constructor(options: TranscriptMapperOptions = {}) {
    this.compact = options.compact === true;
    this.limits = options.limits ?? TRANSPORT_LIMITS;
  }

  /**
   * La etiqueta del modelo vigente (`Gemini 3.8 Flash (High)`), la ultima que
   * la CLI le anuncio al modelo. null hasta el primer aviso.
   */
  get currentModel(): string | null {
    return this.model;
  }

  get currentEffort(): string | null {
    return this.effort;
  }

  /** Cuantos eventos `assistant` salieron. Es lo que cuenta el medidor. */
  get assistantMessages(): number {
    return this.assistantCount;
  }

  get requestTokens(): number {
    return this.lastRequestTokens;
  }

  get outputTokens(): number {
    return this.lastOutputTokens;
  }

  get hasTokens(): boolean {
    return this.tokensSeen;
  }

  /** true si el uso cambio sin nuevos eventos (para PollResult.usageChanged). */
  takeTokensDirty(): boolean {
    const dirty = this.tokensDirty;
    this.tokensDirty = false;
    return dirty;
  }

  /** true si esta lectura descarto pasos por un rewind: el seguidor emite `reset: true`. */
  takeRewound(): boolean {
    const rewound = this.rewoundFlag;
    this.rewoundFlag = false;
    return rewound;
  }

  /**
   * true si la conversacion compacto despues del ultimo paso de planificacion.
   * La status line sigue publicando los tokens de antes hasta la peticion
   * siguiente (medido: 15 671 antes y despues de `/compact`), y el medidor
   * tiene que decir "sin medir" (§6.37).
   */
  get compacted(): boolean {
    return (
      this.checkpointStep !== null &&
      this.assistantCount > 0 &&
      (this.plannerStep === null || this.checkpointStep > this.plannerStep)
    );
  }

  /** Las referencias a imagenes registradas para un evento. */
  getImageTargets(eventId: string): AntigravityImageTarget | undefined {
    return this.imageTargets.get(eventId);
  }

  /** Lista de archivos y artefactos de planes descubiertos. */
  getPlanFiles(): readonly string[] {
    return [...this.planFiles];
  }

  /** Subagentes en ejecucion lanzados desde `launchedAt`. */
  runningSubagents(launchedAt: number): readonly ConversationSubagent[] {
    return [...this.subagents.values()].filter((s) => s.startedAt === 0 || s.startedAt >= launchedAt);
  }

  /**
   * Las partes rehechas de eventos ya entregados desde la ultima llamada, sin
   * las de eventos de `fresh`: lo que cambio en un evento de este mismo lote ya
   * viaja dentro de el. Vacia la lista.
   */
  takeParts(fresh: ReadonlySet<string>): PartsUpdate[] {
    const updates: PartsUpdate[] = [];
    for (const [eventId, parts] of this.partUpdates) {
      if (!fresh.has(eventId)) updates.push({ eventId, parts });
    }
    this.partUpdates = new Map();
    return updates;
  }

  /**
   * true si hay una llamada del ultimo paso de planificacion sin resultado,
   * pedida desde `launchedAt`. Ver `SessionFollower.hasOpenToolCall`: la
   * llamada se escribe al transcript **antes** de que se conteste su permiso.
   */
  hasOpenToolCall(launchedAt: number): boolean {
    return this.pending.some((call) => call.at === 0 || call.at >= launchedAt);
  }

  reset(): void {
    this.steps.clear();
    this.plannerStep = null;
    this.pending = [];
    this.plannerCalls = new Map();
    this.answered.clear();
    this.model = null;
    this.effort = null;
    this.assistantCount = 0;
    this.checkpointStep = null;
    this.failureStep = null;
    this.spoken = null;
    this.spokenBefore.clear();
    this.partUpdates = new Map();
    this.imageTargets.clear();
    this.lastRequestTokens = 0;
    this.lastOutputTokens = 0;
    this.tokensSeen = false;
    this.tokensDirty = false;
    this.planFiles.clear();
    this.subagents.clear();
    this.highestStep = -1;
    this.emitted.clear();
    this.rewoundFlag = false;
  }

  /**
   * Descarta los pasos `>= fromStep` cuando `agy` escribe un `USER_INPUT` nuevo
   * despues de un rewind (§12.25): la CLI agrega la linea al final con el
   * `step_index` al que volvio sin truncar las viejas.
   */
  private truncateFrom(fromStep: number): void {
    this.rewoundFlag = true;
    for (const [idx, ev] of this.emitted) {
      if (idx < fromStep) continue;
      const isNotice = ev.parts.length === 1 && ev.parts[0]?.kind === 'notice';
      if (ev.role === 'assistant' && ev.parts.length > 0 && !isNotice) {
        this.assistantCount = Math.max(0, this.assistantCount - 1);
      }
      ev.parts = [];
      this.steps.delete(idx);
      this.spokenBefore.delete(idx);
      this.imageTargets.delete(`s${idx}`);
      this.partUpdates.delete(`s${idx}`);
    }
    for (const key of [...this.steps.keys()]) {
      if (key >= fromStep) this.steps.delete(key);
    }
    if (this.plannerStep !== null && this.plannerStep >= fromStep) {
      this.plannerStep = null;
      this.pending = [];
      this.plannerCalls = new Map();
    }
    if (this.checkpointStep !== null && this.checkpointStep >= fromStep) this.checkpointStep = null;
    if (this.failureStep !== null && this.failureStep >= fromStep) this.failureStep = null;
    for (const toolUseId of [...this.subagents.keys()]) {
      const m = /^s(\d+):/.exec(toolUseId);
      if (m !== null && Number(m[1]) >= fromStep) this.subagents.delete(toolUseId);
    }
    this.highestStep = fromStep - 1;
  }

  consume(
    rawRecord: Record<string, unknown>,
    _lineNumber: number,
    events: EventLookup,
  ): ConversationEvent | null {
    const stepIndex = rawRecord['step_index'];
    const type = rawRecord['type'];
    if (typeof stepIndex !== 'number' || !Number.isInteger(stepIndex) || stepIndex < 0) return null;
    if (typeof type !== 'string') return null;

    const record = this.compact ? decodeCompactStep(rawRecord) : rawRecord;
    const source = record['source'];
    const stamp = typeof record['created_at'] === 'string' ? Date.parse(record['created_at']) : Number.NaN;
    const at = Number.isFinite(stamp) ? stamp : 0;
    const memo = this.steps.get(stepIndex);

    if (type === 'USER_INPUT' && source === 'USER_EXPLICIT') {
      return this.userInput(stepIndex, record, at, memo, events);
    }
    if (type === 'CHECKPOINT' && source === 'SYSTEM') return this.checkpoint(stepIndex, at, events);
    if (type === 'ERROR_MESSAGE' && source === 'SYSTEM') return this.failure(stepIndex, record, at, memo, events);
    if (source !== 'MODEL') return null;
    if (type === 'PLANNER_RESPONSE') {
      return this.plannerResponse(stepIndex, record, at, memo, events);
    }
    return this.toolResult(stepIndex, record, at, memo, events);
  }

  private userInput(
    stepIndex: number,
    record: Record<string, unknown>,
    at: number,
    memo: StepMemo | undefined,
    events: EventLookup,
  ): ConversationEvent | null {
    const content = typeof record['content'] === 'string' ? record['content'] : '';
    const { text: rawText, spoken, settingsChanges } = unwrapUserInput(content);

    const pastedPaths = pastedImagePaths(rawText);
    const text = withoutPastedImageLines(rawText).trim();

    const contentMedia: { mimeType: string; uri: string }[] = [];
    const rawMedia = record['media'];
    if (Array.isArray(rawMedia)) {
      for (const item of rawMedia) {
        const mediaRecord = asRecord(item);
        if (mediaRecord !== null && typeof mediaRecord['uri'] === 'string') {
          const mimeType = typeof mediaRecord['mime_type'] === 'string' ? mediaRecord['mime_type'] : 'image/png';
          // Hablando, el adjunto es el audio (§12.22): no es una imagen.
          if (mimeType.startsWith('image/')) contentMedia.push({ mimeType, uri: mediaRecord['uri'] });
        }
      }
    }

    const parts: ConversationPart[] = [];
    for (const [index, p] of pastedPaths.entries()) {
      parts.push({
        kind: 'image',
        index,
        mediaType: pastedImageMediaType(p) ?? 'image/png',
        source: 'pasted',
      });
    }
    for (const [index, m] of contentMedia.entries()) {
      parts.push({
        kind: 'image',
        index: pastedPaths.length + index,
        mediaType: m.mimeType,
        source: 'content',
      });
    }

    if (text.length > 0 && !COMPACT_COMMAND.test(text)) {
      parts.push({ kind: 'text', ...cut(text, this.limits.textMaxChars) });
    }

    // Un `USER_INPUT` con contenido real por debajo del paso mas alto es una
    // nueva rama tras un rewind (§12.25) si trae contenido distinto o marca de
    // tiempo posterior. Si es la misma reescritura de un paso viejo (o viene
    // vacio), conserva lo anterior y no re-aplica avisos viejos de modelo.
    const prev = this.emitted.get(stepIndex);
    const isRewind =
      parts.length > 0 &&
      stepIndex < this.highestStep &&
      (prev === undefined ||
        (at > 0 && prev.at > 0 && at > prev.at) ||
        JSON.stringify(prev.parts) !== JSON.stringify(parts));
    let activeMemo = memo;
    if (isRewind) {
      this.truncateFrom(stepIndex);
      activeMemo = undefined;
    }

    // Un aviso de modelo cuenta una sola vez: releerlo despues de otros lo
    // volveria a poner como vigente.
    if (activeMemo === undefined) {
      for (const change of settingsChanges) {
        const label = parseSettingsChange(change);
        if (label === null) continue;
        this.model = label;
        this.effort = splitModelLabel(label).effort;
      }
      this.steps.set(stepIndex, { kind: 'user' });
      // Lo que fallo antes se quedo sin respuesta: su aviso no se toca mas.
      this.failureStep = null;
      this.spoken = spoken;
    }

    if (parts.length === 0) return null;
    const eventId = `s${stepIndex}`;
    this.imageTargets.set(eventId, { pastedPaths, contentMedia });
    return this.emit(stepIndex, 'user', at, parts, events);
  }

  /**
   * El paso `CHECKPOINT` de `SYSTEM` que deja la compactacion ("# Resuming from
   * a compaction", el unico del historial de la maquina): el aviso en el hilo.
   * No cuenta como respuesta ni lleva modelo.
   */
  private checkpoint(stepIndex: number, at: number, events: EventLookup): ConversationEvent | null {
    if (this.checkpointStep === null || stepIndex > this.checkpointStep) this.checkpointStep = stepIndex;
    const eventId = `s${stepIndex}`;
    if (events.find(eventId) !== undefined) return null;
    return noticeEvent(eventId, at, { kind: 'notice', notice: 'compacted', detail: '' });
  }

  /**
   * El paso `ERROR_MESSAGE` de `SYSTEM` que deja cada intento fallido de hablar
   * con el modelo: sin red, o "No capacity available" (§12.21).
   *
   * La CLI reintenta varias veces y lo muestra en una sola linea, que se va si el
   * modelo contesta: aca los intentos seguidos son un solo aviso, con el ultimo
   * texto, y `recovered` lo saca. Si no contesta, queda. El intento en el que se
   * rinde no escribe nada, y sin este aviso el hilo no decia por que no hubo
   * respuesta.
   */
  private failure(
    stepIndex: number,
    record: Record<string, unknown>,
    at: number,
    memo: StepMemo | undefined,
    events: EventLookup,
  ): ConversationEvent | null {
    // Releer un intento de una tanda que ya termino no la vuelve a abrir.
    if (memo !== undefined && this.failureStep === null) return null;
    this.steps.set(stepIndex, { kind: 'failure' });

    const text = [record['error'], record['content']].find((value) => typeof value === 'string');
    const part: ConversationPart = {
      kind: 'notice',
      notice: 'error',
      detail: typeof text === 'string' ? text.trim().slice(0, NOTICE_DETAIL_MAX_CHARS) : '',
    };
    if (this.failureStep !== null) {
      this.setParts(`s${this.failureStep}`, [part], events);
      return null;
    }
    this.failureStep = stepIndex;
    return noticeEvent(`s${stepIndex}`, at, part);
  }

  /** El modelo contesto: el aviso de los intentos anteriores se va. Un evento sin partes no se entrega. */
  private recovered(events: EventLookup): void {
    if (this.failureStep === null) return;
    this.setParts(`s${this.failureStep}`, [], events);
    this.failureStep = null;
  }

  /** Cambia las partes de un evento ya entregado, y lo anota para la pagina si cambiaron. */
  private setParts(eventId: string, parts: ConversationPart[], events: EventLookup): void {
    const existing = events.find(eventId);
    if (existing === undefined || JSON.stringify(existing.parts) === JSON.stringify(parts)) return;
    existing.parts = parts;
    this.partUpdates.set(eventId, parts);
  }

  private plannerResponse(
    stepIndex: number,
    record: Record<string, unknown>,
    at: number,
    memo: StepMemo | undefined,
    events: EventLookup,
  ): ConversationEvent | null {
    const inTok = typeof record['input_tokens'] === 'number' ? record['input_tokens'] : 0;
    const cacheTok = typeof record['cache_read_tokens'] === 'number' ? record['cache_read_tokens'] : 0;
    const outTok = typeof record['output_tokens'] === 'number' ? record['output_tokens'] : 0;
    if (inTok > 0 || cacheTok > 0 || outTok > 0) {
      const prevReq = this.lastRequestTokens;
      const prevOut = this.lastOutputTokens;
      this.lastRequestTokens = inTok + cacheTok;
      this.lastOutputTokens = outTok;
      this.tokensSeen = true;
      if (prevReq !== this.lastRequestTokens || prevOut !== this.lastOutputTokens) {
        this.tokensDirty = true;
      }
    }

    if (memo === undefined && this.spoken !== null) {
      this.spokenBefore.set(stepIndex, this.spoken);
      this.spoken = null;
    }

    const parts: ConversationPart[] = [];
    const written = typeof record['content'] === 'string' ? record['content'].trim() : '';
    const content = afterSpoken(this.spokenBefore.get(stepIndex), written);
    if (content.length > 0) parts.push({ kind: 'text', ...cut(content, this.limits.textMaxChars) });

    const calls: PendingCall[] = [];
    const rawCalls = record['tool_calls'];
    if (Array.isArray(rawCalls)) {
      rawCalls.forEach((item: unknown, index) => {
        const toolUseId = `s${stepIndex}:${index}`;
        const call = asRecord(item);
        const name = call?.['name'];
        const visible = typeof name === 'string' && name.length > 0;
        calls.push({ toolUseId, name: typeof name === 'string' ? name : undefined, at, visible });
        if (!visible) return;
        const args = asRecord(call?.['args']);
        const input = cut(args === null ? '{}' : JSON.stringify(args, null, 2), this.limits.toolInputMaxChars);
        parts.push({ kind: 'tool-call', toolUseId, name, input: input.text, truncated: input.truncated });

        // Descubrir planes generados por herramientas de archivo
        if (name === 'write_file' || name === 'edit_file') {
          const targetPath = typeof args?.['Path'] === 'string' ? args['Path'] : '';
          if (targetPath.toLowerCase().endsWith('.md')) {
            this.planFiles.add(targetPath);
          }
        }

        // Subagentes lanzados por `invoke_subagent`
        if (name === 'invoke_subagent') {
          const role = typeof args?.['Role'] === 'string' ? args['Role'] : '';
          const prompt = typeof args?.['Prompt'] === 'string' ? args['Prompt'] : '';
          const description = (role || prompt || 'Subagent').slice(0, MAX_SUBAGENT_DESCRIPTION);
          this.subagents.set(toolUseId, {
            toolUseId,
            description,
            background: false,
            startedAt: at,
          });
        }
      });
    }

    if (memo === undefined) {
      // Un paso de planificacion nuevo cierra las llamadas de los anteriores.
      this.steps.set(stepIndex, { kind: 'planner' });
      this.recovered(events);
      this.plannerStep = stepIndex;
      this.plannerCalls = new Map(calls.map((call) => [call.toolUseId, call]));
      this.pending = [...calls];
    } else if (this.plannerStep === stepIndex) {
      // El mismo paso reescrito: sus llamadas, menos las que ya tienen resultado.
      for (const call of calls) {
        if (!this.plannerCalls.has(call.toolUseId)) this.plannerCalls.set(call.toolUseId, call);
      }
      this.pending = [...this.plannerCalls.values()].filter((call) => !this.answered.has(call.toolUseId));
    }

    if (parts.length === 0) return null;
    return this.emit(stepIndex, 'assistant', at, parts, events);
  }

  private toolResult(
    stepIndex: number,
    record: Record<string, unknown>,
    at: number,
    memo: StepMemo | undefined,
    events: EventLookup,
  ): ConversationEvent | null {
    let toolUseId: string | null;
    let visible: boolean;
    if (memo !== undefined && memo.kind === 'result' && memo.toolUseId !== null) {
      // Reescrito (un `RUNNING` que paso a `DONE`): la misma llamada de antes.
      toolUseId = memo.toolUseId;
      visible = memo.visible;
    } else {
      const next = this.pending.shift();
      toolUseId = next?.toolUseId ?? null;
      visible = next?.visible ?? false;
      if (next !== undefined) this.answered.add(next.toolUseId);
      if (memo === undefined || next !== undefined) {
        this.steps.set(stepIndex, { kind: 'result', toolUseId, visible });
      }
    }
    if (toolUseId === null || !visible) return null;

    // Si la llamada termino un subagente
    this.subagents.delete(toolUseId);

    const status = typeof record['status'] === 'string' ? record['status'] : '';
    const text = stripStepHeader(typeof record['content'] === 'string' ? record['content'] : '');
    const limited = cut(text, this.limits.toolResultMaxChars);
    return this.emit(
      stepIndex,
      'user',
      at,
      [
        {
          kind: 'tool-result',
          toolUseId,
          text: limited.text,
          isError: isFailedResult(status, text, typeof record['exit_code'] === 'number' ? record['exit_code'] : null),
          truncated: limited.truncated,
          imageCount: 0,
        },
      ],
      events,
    );
  }

  /**
   * El evento de un paso. Si el paso ya habia salido, se le rehacen las partes
   * en el lugar y se anota la actualizacion: dos eventos con el mismo id
   * romperian la vista. Una reescritura que no cambia nada no se anota.
   */
  private emit(
    stepIndex: number,
    role: ConversationRole,
    at: number,
    parts: ConversationPart[],
    events: EventLookup,
  ): ConversationEvent | null {
    if (stepIndex > this.highestStep) this.highestStep = stepIndex;
    const eventId = `s${stepIndex}`;
    const existing = events.find(eventId);
    if (existing !== undefined) {
      if (existing.parts.length === 0) {
        // Paso que quedo vaciado por un rewind: reutiliza el hueco con su nueva rama.
        existing.role = role;
        existing.at = at;
        existing.model = role === 'assistant' ? this.model : null;
        existing.effort = role === 'assistant' ? this.effort : null;
        existing.parts = parts;
        if (role === 'assistant') this.assistantCount += 1;
        this.emitted.set(stepIndex, existing);
        return null;
      }
      if (existing.role === role) this.setParts(eventId, parts, events);
      return null;
    }

    if (role === 'assistant') this.assistantCount += 1;
    const created: ConversationEvent = {
      eventId,
      role,
      at,
      parts,
      model: role === 'assistant' ? this.model : null,
      usage: null,
      effort: role === 'assistant' ? this.effort : null,
      durationMs: null,
      queued: false,
    };
    this.emitted.set(stepIndex, created);
    return created;
  }
}
