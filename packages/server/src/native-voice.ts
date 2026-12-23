import type { NativeVoiceCapability, NativeVoiceControl, NativeVoiceMode, TerminalId } from '@agent-workbench/shared';
import type { VoiceOrder } from './voice-command.js';
import type { HeldKey } from './voice-dictation.js';

const SPACE_REPEAT_MS = 35;
const F8 = '\u001b[19~';

interface VoiceSession {
  owner: object;
  mode: NativeVoiceMode;
  control: NativeVoiceControl;
  timer: unknown | null;
  pending: boolean;
  /** Con una tecla mantenida: cuantas veces se escribio, desde cuando y lo que se vio de la CLI (§5.3.3). */
  typed: number;
  startedAt: number;
  state: 'none' | 'warmup' | 'recording';
  before: string | null;
  /** Con una que se maneja mirando la pantalla: lo que ordeno la ventana. Vale la primera orden. */
  order: VoiceOrder | null;
}

/**
 * Una voz que arranco con un comando y se termina mirando la pantalla
 * (`voice-command.ts`): la ventana que la pidio y lo que ordeno.
 */
export interface CommandVoice {
  readonly owner: object;
  readonly mode: NativeVoiceMode;
  readonly order: VoiceOrder | null;
}

export type VoiceStopResult = 'none' | 'pending' | 'recorded' | 'cancelled' | 'following';

export interface NativeVoiceControllerOptions {
  capabilityOf: (terminalId: TerminalId) => NativeVoiceCapability | null;
  isAlive: (terminalId: TerminalId) => boolean;
  write: (terminalId: TerminalId, data: string) => boolean;
  repeatEvery?: (callback: () => void, ms: number) => unknown;
  stopRepeating?: (timer: unknown) => void;
  now?: () => number;
  /**
   * Se cancelo una tecla mantenida sin haber visto que la CLI grabara. No se
   * escribe Esc: con su dictado apagado interrumpiria al agente (01-12-2026).
   * Quien lo recibe mira la pantalla y decide. Ausente: Esc, como siempre.
   */
  onHoldCancelled?: (terminalId: TerminalId, owner: object, held: HeldKey) => void;
  /**
   * Arranco una voz con un comando: se la sigue mirando la pantalla hasta que
   * termina, y recien ahi se resuelve (23-12-2026). El controlador no escribe la
   * tecla que la termina: con un permiso abierto la contestaria.
   */
  followCommand: (terminalId: TerminalId, voice: CommandVoice) => Promise<void>;
}

/** La voz que arranca con un comando: terminarla es de quien mira la pantalla. */
function isCommandControl(control: NativeVoiceControl): boolean {
  return control === 'antigravity-dictation' || control === 'antigravity-live';
}

/** Acciones acotadas a los flujos de voz que declaran los adaptadores. */
export class NativeVoiceController {
  private readonly sessions = new Map<TerminalId, VoiceSession>();
  private readonly repeatEvery: (callback: () => void, ms: number) => unknown;
  private readonly stopRepeating: (timer: unknown) => void;
  private readonly now: () => number;

  constructor(private readonly options: NativeVoiceControllerOptions) {
    this.now = options.now ?? Date.now;
    this.repeatEvery = options.repeatEvery ?? ((callback, ms) => setInterval(callback, ms));
    this.stopRepeating = options.stopRepeating ?? ((timer) => clearInterval(timer as ReturnType<typeof setInterval>));
  }

  async start(
    terminalId: TerminalId,
    owner: object,
    mode: NativeVoiceMode,
    canStart?: () => boolean | Promise<boolean>,
  ): Promise<boolean> {
    if (!this.options.isAlive(terminalId)) return false;
    const current = this.sessions.get(terminalId);
    // Una que se esta terminando no es una que ya arranco: hasta que no termine no empieza otra.
    if (current !== undefined) return current.owner === owner && current.mode === mode && current.order === null;

    const capability = this.options.capabilityOf(terminalId);
    const control = capability?.modes.find((item) => item.mode === mode)?.control;
    if (control === undefined) return false;

    const session: VoiceSession = {
      owner, mode, control, timer: null, pending: true, typed: 0, startedAt: 0, state: 'none', before: null, order: null,
    };
    this.sessions.set(terminalId, session);
    let allowed = true;
    if (canStart !== undefined) {
      try {
        allowed = await canStart();
      } catch {
        allowed = false;
      }
    }
    if (!allowed) {
      if (this.sessions.get(terminalId) === session) this.sessions.delete(terminalId);
      return false;
    }
    if (this.sessions.get(terminalId) !== session) return false;
    if (!this.options.isAlive(terminalId)) {
      this.sessions.delete(terminalId);
      return false;
    }
    if (!this.startControl(terminalId, session)) {
      this.sessions.delete(terminalId);
      return false;
    }
    session.pending = false;
    return true;
  }

  /**
   * Detiene la voz de esa terminal y dice que habia: `recorded` estaba grabando
   * (y no se cancelo: hay un dictado que recoger, §5.3.3); `cancelled`, se
   * descarto; `pending`, ni habia empezado; `none`, no era de ese socket o modo.
   * `following`: la termina quien mira la pantalla, que avisa como quedo.
   */
  stopRecording(terminalId: TerminalId, owner: object, mode: NativeVoiceMode, cancel = false): VoiceStopResult {
    const session = this.sessions.get(terminalId);
    if (session === undefined || session.owner !== owner || session.mode !== mode) return 'none';
    if (session.pending) {
      this.sessions.delete(terminalId);
      return 'pending';
    }
    if (isCommandControl(session.control)) {
      session.order ??= cancel ? 'cancel' : 'stop';
      return 'following';
    }
    this.finish(terminalId, session, cancel);
    return cancel ? 'cancelled' : 'recorded';
  }

  stop(terminalId: TerminalId, owner: object, mode: NativeVoiceMode, cancel = false): boolean {
    return this.stopRecording(terminalId, owner, mode, cancel) !== 'none';
  }

  releaseSocket(owner: object): void {
    for (const [terminalId, session] of this.sessions) {
      if (session.owner !== owner) continue;
      // Sin la ventana la CLI sigue con el microfono abierto: se la termina igual, mirando la pantalla.
      if (isCommandControl(session.control) && !session.pending) session.order ??= 'cancel';
      else this.finish(terminalId, session, true);
    }
  }

  releaseTerminal(terminalId: TerminalId): void {
    const session = this.sessions.get(terminalId);
    if (session !== undefined) this.finish(terminalId, session, true);
  }

  isActive(terminalId: TerminalId): boolean {
    return this.sessions.has(terminalId);
  }

  /** Esa voz sigue siendo la de la pestana. Deja de serlo si la pestana se cierra o el servidor se apaga. */
  follows(terminalId: TerminalId, voice: CommandVoice): boolean {
    return this.sessions.get(terminalId) === voice;
  }

  /**
   * La tecla que esa ventana mantiene abajo en esa terminal, con lo escrito hasta
   * ahora. null sin ninguna, o si su voz no se mantiene con una tecla.
   */
  held(terminalId: TerminalId, owner: object, mode: NativeVoiceMode): HeldKey | null {
    const session = this.sessions.get(terminalId);
    if (session === undefined || session.owner !== owner || session.mode !== mode || session.pending) return null;
    return session.control === 'claude-hold-space' ? this.heldOf(session) : null;
  }

  /** La CLI dijo que falta mantener, o que graba. No vuelve atras. */
  noteHold(terminalId: TerminalId, owner: object, state: 'warmup' | 'recording'): void {
    const session = this.sessions.get(terminalId);
    if (session === undefined || session.owner !== owner || session.state === 'recording') return;
    session.state = state;
  }

  /** Lo que habia en la caja de la CLI al arrancar: vale lo primero que se vio. */
  noteHeldBox(terminalId: TerminalId, owner: object, text: string): void {
    const session = this.sessions.get(terminalId);
    if (session !== undefined && session.owner === owner) session.before ??= text;
  }

  dispose(): void {
    for (const [terminalId, session] of this.sessions) this.finish(terminalId, session, true, true);
  }

  private heldOf(session: VoiceSession): HeldKey {
    return { typed: session.typed, heldMs: this.now() - session.startedAt, state: session.state, before: session.before };
  }

  private startControl(terminalId: TerminalId, session: VoiceSession): boolean {
    switch (session.control) {
      case 'claude-hold-space':
        if (!this.options.write(terminalId, ' ')) return false;
        session.startedAt = this.now();
        session.typed = 1;
        session.timer = this.repeatEvery(() => {
          if (this.sessions.get(terminalId) !== session) return;
          if (!this.options.isAlive(terminalId) || !this.options.write(terminalId, ' ')) {
            this.finish(terminalId, session, false);
            return;
          }
          session.typed += 1;
        }, SPACE_REPEAT_MS);
        return true;
      case 'antigravity-dictation':
      case 'antigravity-live': {
        if (!this.options.write(terminalId, session.control === 'antigravity-live' ? '/voice live\r' : '/voice dictate\r')) return false;
        const over = (): void => {
          if (this.sessions.get(terminalId) === session) this.sessions.delete(terminalId);
        };
        void this.options.followCommand(terminalId, session).then(over, over);
        return true;
      }
      case 'codex-live-f8':
        return this.options.write(terminalId, F8);
    }
  }

  /** `closing`: el servidor se apaga, y nadie mira ya la pantalla de una tecla cancelada. */
  private finish(terminalId: TerminalId, session: VoiceSession, cancel: boolean, closing = false): void {
    if (this.sessions.get(terminalId) !== session) return;
    this.sessions.delete(terminalId);
    if (session.pending) return;
    if (session.timer !== null) {
      this.stopRepeating(session.timer);
      session.timer = null;
    }

    let data = '';
    switch (session.control) {
      case 'claude-hold-space':
        if (cancel && (session.state === 'recording' || this.options.onHoldCancelled === undefined)) data = '\u001b';
        else if (cancel && !closing) this.options.onHoldCancelled?.(terminalId, session.owner, this.heldOf(session));
        break;
      case 'antigravity-dictation':
      case 'antigravity-live':
        // Se cierra la pestana o el servidor: su CLI se va, y con ella el microfono. Una tecla contestaria un permiso abierto.
        break;
      case 'codex-live-f8':
        data = F8;
        break;
    }
    if (data !== '') this.options.write(terminalId, data);
  }
}
