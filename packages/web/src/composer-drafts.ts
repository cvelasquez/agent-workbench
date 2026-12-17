/**
 * Lo escrito en el cuadro de cada pestana y todavia no mandado (§6.29).
 *
 * Dos memorias, y conviene no mezclarlas:
 *
 *  - **La de la pagina** (`get` y `put`): el texto y todas las fichas, imagenes
 *    incluidas. Es lo que hace que cambiar de pestana, o de ancho (§6.25), no
 *    cueste el mensaje a medio escribir. Vivia en `Composer.tsx`; vive aca
 *    porque el cuadro no esta montado sin pestanas, y los borradores del
 *    servidor llegan al conectar.
 *  - **La del servidor**: el texto y los textos pegados, despues de una pausa
 *    del teclado, para que sobrevivan a cerrar la app (mejoras de la 0.4.0).
 *
 * **Entre ventanas, en vivo** (09-10-2026). El servidor manda cada cambio a
 * todas las ventanas, tambien a la que lo escribio, y al conectar manda la foto
 * de todas las pestanas (`restore`). Lo que llega va al cuadro si en esta
 * pagina no hay nada propio que el servidor no tenga: nada esperando la pausa,
 * nada mandado sin su eco, nada que no se pudo guardar. Antes iba solo al
 * cuadro de una pestana vacia que nadie habia tocado, y el telefono se quedaba
 * con el texto de cuando se abrio.
 *
 * Tres carreras que esto tiene que cubrir:
 *
 *  - **Lo mandado y todavia sin eco**: lo que llega antes del eco lo guardo el
 *    servidor antes, y lo propio lo va a pisar. No se muestra.
 *  - **Un envio del cuadro**: lo que llega antes de que el servidor vacie el
 *    borrador es de antes del envio. Al reconectar, el servidor contesta con la
 *    foto antes de procesar el envio que estaba en la cola, y el mensaje ya
 *    mandado volveria al cuadro.
 *  - **Lo que se mando por un socket que se cayo**: la foto de la reconexion
 *    dice si llego. Si el servidor sigue como estaba, se perdio y sale otra vez;
 *    si otra ventana lo cambio en el medio, gana el servidor: es lo ultimo que
 *    se escribio.
 *
 * **No se manda nada hasta saber que el servidor los guarda**: el primer
 * `composer.drafts` de cada conexion lo dice. Uno anterior contestaria cada
 * pausa del teclado con un cartel de mensaje invalido. Lo que espera sale con
 * ese mensaje.
 *
 * Sin React ni DOM: lo prueba `check-composer-drafts.mjs` con un reloj de
 * mentira.
 */

import {
  composerDraftChars,
  detachReplyQuote,
  isEmptyComposerDraft,
  MAX_COMPOSER_DRAFT_CHARS,
  sameComposerDraft,
  withReplyQuote,
  type ComposerDraft,
  type ComposerDraftEntry,
  type TerminalId,
} from '@agent-workbench/shared';
import { mergePrefill } from './agent-ui.js';
import { nextPasteNumber, pasteReference, pastedLineCount, referencedPasteNumbers } from './composer-paste.js';
import { assembleMessage } from './composer-paste.js';
import type { Attachment } from './useComposerAttachments.js';

/** Cuanto se espera despues de la ultima tecla para guardar. */
export const DRAFT_SAVE_DELAY_MS = 800;
const MAX_PENDING_SUBMIT_DRAFTS = 256;

/** Lo escrito en una pestana, tal como esta en el cuadro. */
export interface LocalDraft {
  text: string;
  items: Attachment[];
  /** El mensaje del agente que se cita ("Responder", hito 67, §6.42), o null. */
  quote: string | null;
}

/** Una pestana en la que no se escribio nada. */
export const EMPTY_LOCAL_DRAFT: LocalDraft = { text: '', items: [], quote: null };

/** Lo que se guarda de lo escrito: el texto, los textos pegados y la cita, sin imagenes ni archivos. */
export function draftOf(local: LocalDraft): ComposerDraft {
  const draft: ComposerDraft = {
    text: local.text,
    pasted: local.items.flatMap((item) => (item.kind === 'text' ? [{ number: item.number, text: item.text }] : [])),
  };
  return local.quote === null || local.quote === undefined ? draft : { ...draft, quote: local.quote };
}

/** Un borrador guardado, de vuelta como fichas del cuadro. */
export function localDraftOf(draft: ComposerDraft, newId: () => string): LocalDraft {
  return {
    text: draft.text,
    items: draft.pasted.map((paste) => ({
      id: newId(),
      kind: 'text' as const,
      number: paste.number,
      text: paste.text,
      lines: pastedLineCount(paste.text),
    })),
    quote: draft.quote ?? null,
  };
}

/**
 * Un texto prellenado en lo escrito de una pestana: antes de lo escrito, como
 * siempre (`mergePrefill`), y sus textos pegados (hito 49: la respuesta del
 * revisor) como fichas nuevas, con su marca al final del texto prellenado. Cada
 * ficha toma un numero que no usa ninguna otra ni ninguna marca de lo escrito.
 *
 * Un mensaje que vuelve (Detener, Editar, "Volver aqui", la cola, uno
 * programado) trae su cita al final (hito 67): va a su recuadro. Si ya hay otra
 * puesta, esa se queda, que es la del mensaje que se esta escribiendo, y la que
 * vuelve sigue escrita en su texto: no se pierde ninguna.
 */
export function mergePrefillDraft(
  local: LocalDraft,
  prefill: { text: string; pasted: readonly string[] },
  newId: () => string,
): LocalDraft {
  const taken = [
    ...local.items.flatMap((item) => (item.kind === 'text' ? [item.number] : [])),
    ...referencedPasteNumbers(local.text),
  ];
  const chips: Attachment[] = [];
  for (const text of prefill.pasted) {
    const number = nextPasteNumber([...taken, ...chips.map((chip) => (chip.kind === 'text' ? chip.number : 0))]);
    chips.push({ id: newId(), kind: 'text', number, text, lines: pastedLineCount(text) });
  }
  const own = local.quote ?? null;
  const returned = detachReplyQuote(prefill.text);
  const body = own === null ? returned.text : prefill.text;
  const references = chips.map((chip) => (chip.kind === 'text' ? pasteReference(chip.number) : '')).join(' ');
  const text = references.length === 0 ? body : `${body}\n\n${references}`;
  return {
    // Solo llevaba una imagen y la cita: no hay nada que poner antes de lo escrito.
    text: text.trim().length === 0 ? local.text : mergePrefill(local.text, text),
    items: [...local.items, ...chips],
    quote: own ?? returned.quote,
  };
}

/**
 * Donde estaba el cursor del cuadro en una pestana, y hasta donde se habia
 * desplazado (0.5.0). Solo en la pagina: no va al servidor ni sobrevive a una
 * recarga.
 *
 * El cuadro es uno solo y cambia de texto con la pestana. Sin esto, al volver
 * quedaba mostrando el principio del texto, con el cursor invisible al final:
 * el usuario leyo una lista que parecia terminar en el punto 4 y siguio
 * numerando desde ahi.
 */
export interface DraftView {
  selectionStart: number;
  selectionEnd: number;
  /** La seleccion se hizo hacia atras (`selectionDirection` 'backward'). */
  backward: boolean;
  scrollTop: number;
}

/** Lo que el cuadro tiene que poner al volver a una pestana. `'end'` es "bajar hasta el cursor, al final". */
export interface RestoredView {
  start: number;
  end: number;
  direction: 'forward' | 'backward';
  scrollTop: number | 'end';
}

/**
 * Donde dejar el cursor y el scroll al volver a una pestana: lo recordado, sin
 * pasar del texto que hay; o, si no hay nada recordado —un borrador que llego
 * del servidor, una pestana que nunca se miro—, el cursor al final y el cuadro
 * abajo, donde se sigue escribiendo.
 */
export function viewToRestore(textLength: number, view: DraftView | undefined): RestoredView {
  if (view === undefined) return { start: textLength, end: textLength, direction: 'forward', scrollTop: 'end' };
  const clamp = (value: number): number => Math.min(Math.max(0, value), textLength);
  const start = clamp(view.selectionStart);
  const end = Math.max(start, clamp(view.selectionEnd));
  return { start, end, direction: view.backward ? 'backward' : 'forward', scrollTop: Math.max(0, view.scrollTop) };
}

/** Pasa del tope: no se puede guardar, y el cuadro lo avisa. */
export function draftTooLong(local: LocalDraft): boolean {
  return composerDraftChars(draftOf(local)) > MAX_COMPOSER_DRAFT_CHARS;
}

/** Dos borradores que guardan lo mismo. Vacio y ausente son lo mismo: no guardan nada. */
function equivalent(a: ComposerDraft | undefined, b: ComposerDraft): boolean {
  if (a === undefined || isEmptyComposerDraft(a)) return isEmptyComposerDraft(b);
  return sameComposerDraft(a, b);
}

const NOTHING: ComposerDraft = { text: '', pasted: [] };

/** Lo del servidor en el cuadro, sin perder las imagenes ni los archivos pegados aca: esos no viajan. */
function withServerText(draft: ComposerDraft, local: LocalDraft | undefined, newId: () => string): LocalDraft {
  const fromServer = localDraftOf(draft, newId);
  const kept = (local?.items ?? []).filter((item) => item.kind !== 'text');
  return { ...fromServer, items: [...fromServer.items, ...kept] };
}

export interface ComposerDraftsDeps {
  send: (terminalId: TerminalId, draft: ComposerDraft) => void;
  /** true con el socket abierto: cerrado, lo que habia que mandar espera. */
  connected: () => boolean;
  setTimer: (callback: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  newId: () => string;
  delayMs?: number;
}

export class ComposerDrafts {
  private readonly local = new Map<TerminalId, LocalDraft>();
  private readonly sentDrafts = new Map<string, { terminalId: TerminalId; draft: LocalDraft; prefillSeen: boolean }>();
  private readonly failedPrefills = new Map<string, TerminalId>();
  /** El cursor y el scroll de cada pestana, al dejarla (`DraftView`). */
  private readonly views = new Map<TerminalId, DraftView>();
  /**
   * Lo que el servidor tiene de cada pestana, o va a tener cuando le llegue lo
   * que esta pagina ya mando. Un cuadro que dice lo mismo esta al dia: no hay
   * nada que mandar, y lo que llega de otra ventana puede reemplazarlo.
   */
  private readonly saved = new Map<TerminalId, ComposerDraft>();
  /** Lo ultimo que dijo el servidor de cada pestana: al reconectar, dice si se perdio algo. */
  private readonly heard = new Map<TerminalId, ComposerDraft>();
  /** Lo que esta pagina mando y el servidor todavia no devolvio. */
  private readonly unconfirmed = new Map<TerminalId, ComposerDraft>();
  /**
   * Se mando el cuadro y el servidor todavia no vacio el borrador. `queued`: el
   * envio espera en la cola de la conexion; `sent`: ya salio por el socket.
   */
  private readonly submitting = new Map<TerminalId, 'queued' | 'sent'>();
  /** Lo que espera la pausa, o saber que el servidor guarda (`handle` null). */
  private readonly pending = new Map<TerminalId, { handle: unknown; draft: ComposerDraft }>();
  private readonly listeners = new Set<(terminalId: TerminalId) => void>();
  /** El servidor de esta conexion guarda borradores: ya llego su `composer.drafts`. */
  private serverKeeps = false;

  constructor(private readonly deps: ComposerDraftsDeps) {}

  /** Lo escrito en una pestana, o undefined si nunca se escribio nada. */
  get(terminalId: TerminalId): LocalDraft | undefined {
    return this.local.get(terminalId);
  }

  /** Lo escrito en una pestana cambio: queda en la pagina y, pasada la pausa, va al servidor. */
  put(terminalId: TerminalId, local: LocalDraft): void {
    this.local.set(terminalId, local);
    this.schedule(terminalId, draftOf(local));
  }

  /** Donde quedo el cursor del cuadro al dejar la pestana. */
  rememberView(terminalId: TerminalId, view: DraftView): void {
    this.views.set(terminalId, view);
  }

  /** Lo recordado de una pestana, o undefined si no hay nada que valga para su texto de ahora. */
  viewOf(terminalId: TerminalId): DraftView | undefined {
    return this.views.get(terminalId);
  }

  /**
   * Se mando lo del cuadro. El servidor borra lo guardado al recibir el envio,
   * asi que aca solo se olvida lo que esperaba salir: saldria el mensaje ya
   * mandado. `sentNow`: el envio salio por el socket en el acto, y no quedo en
   * la cola de la conexion.
   */
  submitted(terminalId: TerminalId, sentNow: boolean, requestId?: string, draft?: LocalDraft): void {
    if (requestId !== undefined && draft !== undefined) {
      this.sentDrafts.set(requestId, { terminalId, draft, prefillSeen: false });
      if (this.sentDrafts.size > MAX_PENDING_SUBMIT_DRAFTS) {
        this.sentDrafts.delete(this.sentDrafts.keys().next().value!);
      }
    }
    this.cancel(terminalId);
    this.local.delete(terminalId);
    this.views.delete(terminalId);
    this.saved.delete(terminalId);
    // Lo que esperaba su eco queda atras: el servidor lo vacia despues de guardarlo.
    this.unconfirmed.delete(terminalId);
    this.submitting.set(terminalId, sentNow ? 'sent' : 'queued');
  }

  /** Recupera un envio rechazado sin borrar lo que se escribio despues. */
  submittedAck(terminalId: TerminalId, requestId: string, delivered: boolean): void {
    const sent = this.sentDrafts.get(requestId);
    if (sent === undefined || sent.terminalId !== terminalId) return;
    this.sentDrafts.delete(requestId);
    if (delivered) return;
    if (!sent.prefillSeen) {
      this.failedPrefills.set(requestId, terminalId);
      if (this.failedPrefills.size > MAX_PENDING_SUBMIT_DRAFTS) {
        this.failedPrefills.delete(this.failedPrefills.keys().next().value!);
      }
    }
    const current = this.local.get(terminalId);
    const own = current?.quote ?? null;
    const returned = sent.draft.quote ?? null;
    let restored = sent.draft;
    if (current !== undefined && (current.text.length > 0 || current.items.length > 0 || (own !== null && returned !== null))) {
      const folded = sent.draft.items.flatMap((item) => item.kind === 'text' ? [{ number: item.number, text: item.text }] : []);
      // Con otra cita ya puesta, la del envio vuelve escrita en su texto (`mergePrefillDraft`).
      const body = withReplyQuote(assembleMessage(folded, sent.draft.text), own === null ? null : returned);
      restored = {
        text: body.length === 0 ? current.text : mergePrefill(current.text, body),
        items: [...sent.draft.items.filter((item) => item.kind !== 'text'), ...current.items],
        quote: own ?? returned,
      };
    } else if (own !== null) {
      // Un comando va solo (hito 67, D7): vuelve escrito, y la cita no se habia ido del cuadro.
      restored = { ...sent.draft, quote: own };
    }
    this.put(terminalId, restored);
    for (const listener of this.listeners) listener(terminalId);
  }

  /** El servidor tambien envia prefill por compatibilidad: esta pagina ya recupera el envio completo. */
  consumeSubmitPrefill(terminalId: TerminalId, requestId: string | undefined): boolean {
    if (requestId === undefined) return false;
    const sent = this.sentDrafts.get(requestId);
    if (sent?.terminalId === terminalId) { sent.prefillSeen = true; return true; }
    if (this.failedPrefills.get(requestId) !== terminalId) return false;
    this.failedPrefills.delete(requestId);
    return true;
  }

  /**
   * Lo que dice el servidor (`composer.drafts`): el primero de cada conexion es
   * la foto de todas las pestanas, y los demas, lo que cambio. Va al cuadro lo
   * de las pestanas que estan al dia; avisa de esas.
   */
  restore(entries: readonly ComposerDraftEntry[]): void {
    const snapshot = !this.serverKeeps;
    this.serverKeeps = true;
    const applied: TerminalId[] = [];
    for (const { terminalId, draft } of entries) {
      if (this.receive(terminalId, draft, snapshot)) applied.push(terminalId);
    }
    for (const terminalId of applied) {
      for (const listener of this.listeners) listener(terminalId);
    }
    // Lo que esperaba a saber si este servidor los guarda.
    for (const [terminalId, entry] of [...this.pending]) {
      if (entry.handle === null) this.sendNow(terminalId);
    }
  }

  /**
   * Se reconecto: puede ser otro servidor, y hasta que diga que guarda no se le
   * manda nada. La cola de la conexion ya salio por el socket nuevo.
   */
  reconnected(): void {
    this.serverKeeps = false;
    for (const [terminalId, how] of [...this.submitting]) {
      /*
        Un envio que salio por el socket que se cayo llego o no va a llegar, y la
        foto que viene lo dice: si no llego, el texto sigue en el servidor y
        vuelve al cuadro. Uno que esperaba en la cola salio recien, despues de
        que el servidor armo la foto: la foto es de antes del envio.
      */
      if (how === 'sent') this.submitting.delete(terminalId);
      else this.submitting.set(terminalId, 'sent');
    }
  }

  /** Solo quedan estas pestanas: lo de las demas se olvida, y lo que esperaba salir no sale. */
  retain(terminalIds: readonly TerminalId[]): void {
    const keep = new Set(terminalIds);
    for (const [requestId, sent] of this.sentDrafts) if (!keep.has(sent.terminalId)) this.sentDrafts.delete(requestId);
    for (const [requestId, terminalId] of this.failedPrefills) if (!keep.has(terminalId)) this.failedPrefills.delete(requestId);
    for (const terminalId of new Set([
      ...this.local.keys(),
      ...this.views.keys(),
      ...this.saved.keys(),
      ...this.heard.keys(),
      ...this.unconfirmed.keys(),
      ...this.submitting.keys(),
      ...this.pending.keys(),
    ])) {
      if (keep.has(terminalId)) continue;
      this.cancel(terminalId);
      this.local.delete(terminalId);
      this.views.delete(terminalId);
      this.saved.delete(terminalId);
      this.heard.delete(terminalId);
      this.unconfirmed.delete(terminalId);
      this.submitting.delete(terminalId);
    }
  }

  /** La pagina se va o se esconde: lo que esperaba la pausa sale ya. */
  flushAll(): void {
    for (const terminalId of [...this.pending.keys()]) this.sendNow(terminalId);
  }

  /** Avisa cuando llega del servidor el borrador de una pestana. Devuelve como dejar de escuchar. */
  onRestored(listener: (terminalId: TerminalId) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Lo que el servidor dice de una pestana. true si cambio lo que hay en su
   * cuadro. `snapshot`: es la foto de una conexion nueva.
   */
  private receive(terminalId: TerminalId, draft: ComposerDraft, snapshot: boolean): boolean {
    const heardBefore = this.heard.get(terminalId);
    this.heard.set(terminalId, draft);

    if (this.submitting.has(terminalId)) {
      // De antes del envio. Vacio, en cambio, es que el servidor ya lo borro.
      if (!isEmptyComposerDraft(draft)) return false;
      this.submitting.delete(terminalId);
    }

    const mine = this.unconfirmed.get(terminalId);
    if (mine !== undefined) {
      if (equivalent(mine, draft)) {
        // El eco de lo propio: llego.
        this.unconfirmed.delete(terminalId);
      } else if (!snapshot) {
        // El servidor lo guardo antes que lo propio, que lo va a pisar.
        return false;
      } else if (equivalent(heardBefore, draft)) {
        // El servidor sigue como estaba: lo mandado se perdio con el socket. Sale otra vez.
        this.unconfirmed.delete(terminalId);
        this.setSaved(terminalId, draft);
        const local = this.local.get(terminalId);
        if (local !== undefined) this.schedule(terminalId, draftOf(local));
        return false;
      } else {
        // Otra ventana lo cambio mientras esta estaba sin conexion: es lo ultimo que se escribio.
        this.unconfirmed.delete(terminalId);
      }
    }

    const local = this.local.get(terminalId);
    const current = local === undefined ? NOTHING : draftOf(local);
    const upToDate = equivalent(this.saved.get(terminalId), current);
    this.setSaved(terminalId, draft);
    // Lo que se esta escribiendo, o lo que no se pudo guardar, no se pisa.
    if (this.pending.has(terminalId) || !upToDate || equivalent(draft, current)) return false;
    this.local.set(terminalId, withServerText(draft, local, this.deps.newId));
    // El texto cambio desde afuera: el cursor recordado era de otro texto.
    this.views.delete(terminalId);
    return true;
  }

  private setSaved(terminalId: TerminalId, draft: ComposerDraft): void {
    if (isEmptyComposerDraft(draft)) this.saved.delete(terminalId);
    else this.saved.set(terminalId, draft);
  }

  private schedule(terminalId: TerminalId, draft: ComposerDraft): void {
    const waiting = this.pending.get(terminalId);
    if (waiting !== undefined && sameComposerDraft(waiting.draft, draft)) return;
    this.cancel(terminalId);
    // Volvio a lo que el servidor ya tiene: no hay nada que mandar.
    if (equivalent(this.saved.get(terminalId), draft)) return;
    const handle = this.deps.setTimer(() => this.sendNow(terminalId), this.deps.delayMs ?? DRAFT_SAVE_DELAY_MS);
    this.pending.set(terminalId, { handle, draft });
  }

  private cancel(terminalId: TerminalId): void {
    const waiting = this.pending.get(terminalId);
    if (waiting === undefined) return;
    if (waiting.handle !== null) this.deps.clearTimer(waiting.handle);
    this.pending.delete(terminalId);
  }

  private sendNow(terminalId: TerminalId): void {
    const waiting = this.pending.get(terminalId);
    if (waiting === undefined) return;
    // Lo llama la pausa, o alguien que no la espera (`flushAll`, `restore`): no queda armada.
    if (waiting.handle !== null) this.deps.clearTimer(waiting.handle);
    if (!this.serverKeeps || !this.deps.connected()) {
      // Espera a que un servidor diga que guarda borradores (`restore`).
      this.pending.set(terminalId, { handle: null, draft: waiting.draft });
      return;
    }
    this.pending.delete(terminalId);
    // Lo que pasa del tope no se guarda, y lo viejo tampoco se queda: se borra.
    const draft = composerDraftChars(waiting.draft) > MAX_COMPOSER_DRAFT_CHARS ? NOTHING : waiting.draft;
    if (equivalent(this.saved.get(terminalId), draft)) return;
    this.deps.send(terminalId, draft);
    this.unconfirmed.set(terminalId, draft);
    this.setSaved(terminalId, draft);
  }
}
