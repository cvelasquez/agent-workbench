/**
 * La voz nativa de la CLI, en el cuadro de escritura (§5.3.3).
 *
 * Al cuadro le interesa arrancar, parar y saber en que estado esta la voz de la
 * pestana que muestra. El servidor es quien escribe en la CLI (`native-voice.ts`);
 * aca solo se manda `agent.voice` y se escuchan sus acuses. Un boton por modo,
 * uno al lado del otro (el microfono y las rayitas, como en una app de chat):
 *
 *  - **Dictado** (Claude Code, Antigravity): se mantiene el boton (o Espacio) y,
 *    al soltar, el servidor espera a que la CLI termine de transcribir, saca el
 *    texto de su caja y lo manda en un `agent.voice.text`. Mientras tanto el
 *    boton queda ocupado y Enviar apagado. Con una CLI que va escribiendo lo que
 *    oye (Claude Code), el servidor lo cuenta mientras la tecla sigue abajo
 *    (`agent.voice.partial`, 03-12-2026) y el cuadro lo pinta en gris: `partial`.
 *  - **En vivo** (Codex, Antigravity): un clic arranca y otro detiene. Colgar no
 *    se da por hecho: el boton sigue en rojo hasta que el servidor avisa que la
 *    CLI colgo. Con un permiso abierto puede no colgar hasta que se conteste, y el
 *    cuadro lo dice (`hangUp`, 23-12-2026): el microfono sigue abierto. Si termina
 *    sin que se pida aca, tambien se dice (`ended`).
 *
 * Sacado de `Composer.tsx` porque el gesto de mantener Espacio se engancha a las
 * teclas del cuadro, que se declaran antes que el resto de la voz.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NativeVoiceCapability, NativeVoiceMode, TerminalId, VoiceHangUpWait } from '@agent-workbench/shared';
import {
  SpaceHoldGesture,
  VOICE_IDLE,
  acceptsPartial,
  endNotice,
  isHoldControl,
  microphoneMode,
  shownVoice,
  spaceHoldMode,
  voiceAfterOrder,
  voiceNoticeMs,
  type OwnVoice,
  type SpaceSnapshot,
  type VoiceNotice,
  type VoicePhase,
  type VoiceState,
} from './composer-voice.js';
import type { AgentConnection } from './connection.js';

export type { VoicePhase };

/** Si el servidor nunca contesta (un corte de red), el boton no queda ocupado para siempre. */
const WAITING_FAILSAFE_MS = 30_000;

interface VoiceSession extends OwnVoice {
  terminalId: TerminalId;
  hold: boolean;
  /** Arranco por mantener Espacio en el cuadro, no por el boton. */
  bySpace: boolean;
}

export interface UseComposerVoiceOptions {
  connection: AgentConnection;
  terminalId: TerminalId | null;
  /** El cuadro esta apagado: sin CLI viva. */
  disabled: boolean;
  nativeVoice: NativeVoiceCapability | null;
  /** Una pregunta o un permiso abierto en la CLI: dictar escribiria sobre su menu. */
  blocked: boolean;
  /** La charla de esta pestana se pidio colgar y sigue abierta, segun el servidor; null si no. */
  hangUp: VoiceHangUpWait | null;
  /** Lo dictado, listo para el cuadro de esa pestana (la que se muestra, o su borrador). */
  onDictated: (terminalId: TerminalId, text: string) => void;
  /** Quita el espacio que escribio el primer toque de una pulsacion larga. */
  onHeldSpace: (snapshot: SpaceSnapshot) => void;
  /** Pedirle a la CLI que encienda su dictado, que estaba apagado. Ausente: no se ofrece. */
  onTurnOn?: () => void;
}

/** Lo que lleva un boton de voz: el gesto del puntero y del teclado. */
export interface VoiceButtonProps {
  onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onLostPointerCapture: () => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
  onKeyUp: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
  onBlur: () => void;
  onClick: () => void;
}

export interface VoiceControl {
  mode: NativeVoiceMode;
  /** Se mantiene apretado (dictado), en vez de un clic para arrancar y otro para parar. */
  hold: boolean;
  /** Mantener Espacio en el cuadro arranca este modo. De una CLI que tiene los dos, el dictado. */
  bySpace: boolean;
  /** Grabando o en vivo ahora: el boton va en rojo. */
  active: boolean;
  /** La CLI esta transcribiendo lo dictado, o todavia no colgo. */
  busy: boolean;
  /** Se pidio colgar la charla y la CLI todavia no lo hizo: sigue en rojo, porque el microfono sigue abierto. */
  ending: boolean;
  disabled: boolean;
  props: VoiceButtonProps;
}

export interface ComposerVoice {
  /** Un boton por modo, en el orden en que la CLI los declara. */
  controls: readonly VoiceControl[];
  /** Hay voz que ofrecer en esta pestana. */
  available: boolean;
  /** Un dictado en curso (grabando o transcribiendo): lo escrito todavia no esta completo. */
  dictating: boolean;
  /** El modo que tiene el microfono abierto ahora, o null. */
  microphone: NativeVoiceMode | null;
  /**
   * Lo que la CLI lleva transcrito del dictado en curso, para pintarlo en el
   * cuadro. null sin dictado, o sin nada todavia. Al soltar queda lo ultimo,
   * hasta que llega el texto final (que puede decir otra cosa) o se cancela.
   */
  partial: string | null;
  notice: VoiceNotice | null;
  dismissNotice: () => void;
  /** El boton del aviso de dictado apagado. */
  turnOn: () => void;
  /** Las teclas del cuadro: true si la tecla se traga (una repeticion de Espacio mantenido). */
  textKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => boolean;
  textKeyUp: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  textBlur: () => void;
  /** Esc con la voz grabando la cancela, en vez de interrumpir al agente. true si habia algo. */
  cancelListening: () => boolean;
}

export function useComposerVoice(options: UseComposerVoiceOptions): ComposerVoice {
  const { connection, terminalId, disabled, nativeVoice, blocked, hangUp, onDictated, onHeldSpace, onTurnOn } = options;
  const [state, setStateValue] = useState<VoiceState>(VOICE_IDLE);
  const [notice, setNotice] = useState<VoiceNotice | null>(null);
  const [partial, setPartial] = useState<string | null>(null);
  const session = useRef<VoiceSession | null>(null);
  const stateRef = useRef<VoiceState>(VOICE_IDLE);
  const setState = useCallback((next: VoiceState) => {
    stateRef.current = next;
    setStateValue(next);
    // Lo dictado a medias es de un dictado abierto: sin ninguno (entregado, cancelado, cortado), se va.
    if (next.phase === 'idle') setPartial(null);
  }, []);

  const modes = useMemo(() => nativeVoice?.modes ?? [], [nativeVoice]);
  const available = !disabled && nativeVoice !== null && modes.length > 0;

  // Lo ultimo, para los gestos que corren fuera del render (un temporizador, una tecla).
  const latest = useRef({ terminalId, disabled, nativeVoice, blocked, hangUp, onDictated, onHeldSpace, available });
  latest.current = { terminalId, disabled, nativeVoice, blocked, hangUp, onDictated, onHeldSpace, available };
  const shown = shownVoice(state, hangUp);

  const finish = useCallback(
    (cancel = false): void => {
      const current = session.current;
      if (current === null) return;
      session.current = null;
      setState(voiceAfterOrder(current.mode, cancel));
      connection.send({
        type: 'agent.voice',
        terminalId: current.terminalId,
        mode: current.mode,
        action: cancel ? 'cancel' : 'stop',
      });
    },
    [connection, setState],
  );

  const start = useCallback(
    (wanted: NativeVoiceMode | null, bySpace = false): boolean => {
      const { terminalId: id, disabled: off, nativeVoice: capability, blocked: stuck } = latest.current;
      if (wanted === null || id === null || off || capability === null) return false;
      if (session.current !== null || stateRef.current.phase !== 'idle' || latest.current.hangUp !== null) return false;
      const option = capability.modes.find((item) => item.mode === wanted);
      if (option === undefined || (wanted === 'dictation' && stuck)) return false;
      if (!connection.send({ type: 'agent.voice', terminalId: id, mode: wanted, action: 'start' })) return false;
      session.current = { terminalId: id, mode: wanted, started: false, hold: isHoldControl(option.control), bySpace };
      setNotice(null);
      setPartial(null);
      setState({ phase: 'listening', mode: wanted });
      return true;
    },
    [connection, setState],
  );

  const toggle = useCallback(
    (wanted: NativeVoiceMode): void => {
      const current = session.current;
      if (current !== null) {
        if (current.mode === wanted) finish(false);
        return;
      }
      start(wanted);
    },
    [finish, start],
  );

  // Mantener Espacio en el cuadro arranca la voz (el dictado, o la en vivo si es la unica), como el boton.
  const gesture = useMemo(
    () =>
      new SpaceHoldGesture({
        canStart: () => {
          const wanted = spaceHoldMode(latest.current.nativeVoice?.modes ?? []);
          return (
            wanted !== null &&
            latest.current.available &&
            session.current === null &&
            stateRef.current.phase === 'idle' &&
            latest.current.hangUp === null &&
            !(wanted === 'dictation' && latest.current.blocked)
          );
        },
        onHold: (snapshot) => {
          latest.current.onHeldSpace(snapshot);
          start(spaceHoldMode(latest.current.nativeVoice?.modes ?? []), true);
        },
        onRelease: () => {
          const current = session.current;
          if (current !== null && current.bySpace && current.hold) finish(false);
        },
        schedule: (callback, ms) => window.setTimeout(callback, ms),
        unschedule: (handle) => window.clearTimeout(handle as number),
      }),
    [finish, start],
  );

  // Cambiar de pestana, o quedarse sin CLI: lo que grababa se descarta.
  useEffect(() => {
    setState(VOICE_IDLE);
    setNotice(null);
    return () => {
      gesture.cancel();
      const current = session.current;
      if (current === null) return;
      session.current = null;
      connection.send({ type: 'agent.voice', terminalId: current.terminalId, mode: current.mode, action: 'cancel' });
    };
  }, [connection, gesture, setState, terminalId]);

  useEffect(() => {
    if (disabled) {
      gesture.cancel();
      finish(true);
      // Sin la CLI no hay microfono: no queda nada por colgar.
      setState(VOICE_IDLE);
    }
  }, [disabled, finish, gesture, setState]);

  useEffect(() => {
    const cancelOnBlur = (): void => {
      gesture.cancel();
      finish(true);
    };
    const cancelWhenHidden = (): void => {
      if (document.hidden) cancelOnBlur();
    };
    window.addEventListener('blur', cancelOnBlur);
    document.addEventListener('visibilitychange', cancelWhenHidden);
    const removeStatus = connection.onStatus((status) => {
      if (status === 'open') return;
      gesture.cancel();
      session.current = null;
      setState(VOICE_IDLE);
    });
    const removeMessages = connection.onMessage((message) => {
      if (message.type === 'agent.voice.status') {
        if (message.terminalId !== latest.current.terminalId) return;
        const current = session.current;
        if (message.active) {
          if (current !== null && current.mode === message.mode) current.started = true;
          return;
        }
        const told = endNotice(current, message.mode);
        if (current !== null && current.mode === message.mode) session.current = null;
        setState(message.transcribing === true ? { phase: 'transcribing', mode: message.mode } : VOICE_IDLE);
        if (told !== null) setNotice(told);
        return;
      }
      if (message.type === 'agent.voice.partial') {
        const voice = { ...stateRef.current, terminalId: latest.current.terminalId };
        if (acceptsPartial(voice, message)) setPartial(message.text.trim().length > 0 ? message.text : null);
        return;
      }
      if (message.type === 'agent.voice.text') {
        if (message.outcome === 'text' && message.text.trim().length > 0) {
          latest.current.onDictated(message.terminalId, message.text.trim());
        }
        if (message.terminalId !== latest.current.terminalId) return;
        setState(VOICE_IDLE);
        if (message.outcome !== 'text') setNotice(message.outcome);
      }
    });
    return () => {
      window.removeEventListener('blur', cancelOnBlur);
      document.removeEventListener('visibilitychange', cancelWhenHidden);
      removeStatus();
      removeMessages();
    };
  }, [connection, finish, gesture, setState]);

  useEffect(() => {
    if (state.phase !== 'transcribing' && state.phase !== 'ending') return;
    const timer = window.setTimeout(() => setState(VOICE_IDLE), WAITING_FAILSAFE_MS);
    return () => window.clearTimeout(timer);
  }, [setState, state.phase]);

  useEffect(() => {
    const ms = notice === null ? null : voiceNoticeMs(notice);
    if (ms === null) return;
    const timer = window.setTimeout(() => setNotice(null), ms);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const turnOn = useCallback((): void => {
    if (onTurnOn === undefined) return;
    onTurnOn();
    setNotice('asked');
  }, [onTurnOn]);

  const controls = useMemo<VoiceControl[]>(
    () =>
      modes.map((option) => {
        const mode = option.mode;
        const hold = isHoldControl(option.control);
        const active = shown.phase === 'listening' && shown.mode === mode;
        const ending = shown.phase === 'ending' && shown.mode === mode;
        const busy = ending || (shown.phase === 'transcribing' && shown.mode === mode);
        // Con otro modo grabando o transcribiendo, este espera; el que graba sigue activo para poder pararlo.
        const off = disabled || (shown.phase !== 'idle' && !active) || (mode === 'dictation' && blocked);
        const props: VoiceButtonProps = {
          onPointerDown: (event) => {
            if (!hold) return;
            event.preventDefault();
            event.currentTarget.focus();
            event.currentTarget.setPointerCapture(event.pointerId);
            start(mode);
          },
          onPointerUp: () => {
            if (session.current?.mode === mode && session.current.hold) finish(false);
          },
          onPointerCancel: () => {
            if (session.current?.mode === mode) finish(true);
          },
          onLostPointerCapture: () => {
            if (session.current?.mode === mode && session.current.hold) finish(true);
          },
          onKeyDown: (event) => {
            if (!hold || (event.key !== ' ' && event.key !== 'Enter')) return;
            event.preventDefault();
            if (!event.repeat) start(mode);
          },
          onKeyUp: (event) => {
            if (!hold || (event.key !== ' ' && event.key !== 'Enter')) return;
            event.preventDefault();
            if (session.current?.mode === mode) finish(false);
          },
          onBlur: () => {
            if (session.current?.mode === mode && session.current.hold) finish(true);
          },
          onClick: () => {
            if (!hold) toggle(mode);
          },
        };
        return { mode, hold, bySpace: spaceHoldMode(modes) === mode, active, busy, ending, disabled: !active && off, props };
      }),
    [blocked, disabled, finish, modes, shown.mode, shown.phase, start, toggle],
  );

  const textKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
      const element = event.currentTarget;
      return gesture.keyDown(
        {
          key: event.key,
          repeat: event.repeat,
          shiftKey: event.shiftKey,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          metaKey: event.metaKey,
          isComposing: event.nativeEvent.isComposing,
        },
        { value: element.value, start: element.selectionStart, end: element.selectionEnd },
      );
    },
    [gesture],
  );

  const textKeyUp = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>): void => gesture.keyUp({ key: event.key }),
    [gesture],
  );

  // Perder el foco con Espacio abajo: el keyup ya no llega al cuadro, asi que cuenta como soltar.
  const textBlur = useCallback((): void => {
    gesture.cancel();
    const current = session.current;
    if (current !== null && current.bySpace && current.hold) finish(false);
  }, [finish, gesture]);

  const cancelListening = useCallback((): boolean => {
    if (session.current === null) return false;
    gesture.cancel();
    finish(true);
    return true;
  }, [finish, gesture]);

  return {
    controls,
    available,
    dictating: state.mode === 'dictation' && state.phase !== 'idle',
    microphone: microphoneMode(shown),
    partial: state.mode === 'dictation' && state.phase !== 'idle' ? partial : null,
    notice,
    dismissNotice: () => setNotice(null),
    turnOn,
    textKeyDown,
    textKeyUp,
    textBlur,
    cancelListening,
  };
}
