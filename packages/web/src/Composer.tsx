/**
 * El cuadro de escritura de la conversacion.
 *
 * Es lo unico de la aplicacion que le escribe a la CLI sin ser el teclado de la
 * terminal, y por eso tiene reglas propias. Ninguna de ellas le quita nada a la
 * terminal: quien escriba en la pestana CLI sigue teniendo `Ctrl+V`, `Alt+V`,
 * `Esc Esc` y todo lo demas intacto (CLAUDE.md 5). Esto es otro widget.
 *
 *  - **Enter envia. Shift+Enter salta de linea.** Al reves de lo que hace la
 *    terminal, donde el salto pide `Ctrl+J`. Es la razon de que exista este
 *    cuadro: el servidor manda el texto como un *pegado*, y adentro de un
 *    pegado los saltos de linea son texto y no un envio. **En una pantalla
 *    tactil, Enter salta de linea** y se manda con el boton: el teclado en
 *    pantalla no tiene Shift+Enter (§6.25).
 *  - **`Ctrl+V` con una imagen deja una miniatura**, no un `Alt+V` disfrazado.
 *    La imagen viaja por el socket, el servidor la escribe en disco y se la
 *    nombra a la CLI por ruta.
 *  - **Un pegado de mas de cuatro lineas se pliega** en una ficha. Se manda
 *    entero; lo que se pliega es como se ve mientras se escribe. Desde el hito
 *    35 lleva un numero, deja su marca (`[Pasted text #1]`) donde estaba el
 *    cursor y se edita en la misma ficha (§6.24).
 *  - **`Esc` interrumpe**, igual que en la terminal, y no borra lo escrito.
 *  - **"Responder" deja aca el mensaje que se cita** (hito 67, §6.42), en su
 *    recuadro, y sale con lo que se escriba. Se quita con su ×, no con `Esc`.
 *
 * El orden de lo que se envia es el que se ve en pantalla: las fichas primero,
 * en el orden en que se pegaron, cada una entre su linea de inicio y la de fin,
 * y despues lo escrito, con las marcas donde se pego (`assembleMessage`). Que
 * coincida con la pantalla es lo unico que lo hace predecible.
 */

import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import {
  CODEX_QUEUE_MAX_TEXT_LENGTH,
  type NativeVoiceCapability,
  type TerminalActivity,
  type TerminalId,
  type VoiceHangUpWait,
} from '@agent-workbench/shared';
import type { VoiceSetupCommands } from './agent-ui.js';
import {
  actionSlots,
  composerButtons,
  dictationInsertion,
  dictationPreview,
  typedSpaceRange,
  type OpenMicrophone,
  type SpaceSnapshot,
} from './composer-voice.js';
import {
  assembleMessage,
  insertPasteReference,
  insertPathAtCursor,
  pastedChipLabel,
  referencedPasteNumbers,
  removePasteReferences,
} from './composer-paste.js';
import {
  EMPTY_LOCAL_DRAFT,
  draftTooLong,
  mergePrefillDraft,
  viewToRestore,
  type ComposerDrafts,
  type DraftView,
} from './composer-drafts.js';
import { formatBytes } from './i18n/format.js';
import { t } from './i18n/index.js';
import { ImageViewer } from './ImageViewer.js';
import { continueList, type ListEdit } from './list-continuation.js';
import { enterSubmits } from './narrow-layout.js';
import { noteTextInsertion } from './note-to-composer.js';
import { composeSubmission } from './reply-quote.js';
import { ComposerQuote } from './ReplyQuote.js';
import { ScheduleMenu } from './ScheduleMenu.js';
import type { ThreadFontSize } from './thread-font.js';
import { newSubmitRequestId } from './thread-status.js';
import type { ComposerPrefill } from './useWorkspace.js';
import { useComposerAttachments, type Attachment, type ComposerFile, type ComposerImage } from './useComposerAttachments.js';
import { useComposerVoice } from './useComposerVoice.js';
import { useDragSize } from './useDragSize.js';
import { useTouch } from './useNarrow.js';
import { takesSuggestion, visibleSuggestion } from './composer-suggestion.js';
import { parseStoredSize, readStored, writeStored } from './window-prefs.js';
import type { AgentConnection } from './connection.js';

/*
  El alto del cuadro.

  Crece con lo que se escribe y se detiene en un tope. Ese tope **se arrastra**
  desde el hito 19: un pedido largo entraba en 260 px solo con scroll, y
  releerlo antes de mandarlo obligaba a recorrerlo de a cuatro lineas.

  Lo arrastrable es el tope, no el alto: el cuadro sigue midiendo lo que mide el
  texto. Un cuadro que se queda grande con dos palabras escritas le come a la
  conversacion el sitio que necesita justo cuando no hace falta.
*/
const MIN_TEXTAREA_PX = 90;
const DEFAULT_TEXTAREA_PX = 260;
const MAX_TEXTAREA_PX = 720;
const TEXTAREA_HEIGHT_KEY = 'agent-workbench.composer-height';

/**
 * Pone un texto en el cuadro, donde esta el cursor: la ruta de un archivo del
 * arbol (§6.4). `focus` lleva el foco al cuadro; no en la vista angosta, donde
 * el cuadro esta en otra vista y el foco abriria el teclado encima del arbol.
 */
export type ComposerInsert = (text: string, focus: boolean) => void;

/**
 * Pone una nota en el cuadro (hito 50, §6.6.2): su texto al final de lo escrito y
 * sus imágenes como si se hubieran pegado. `focus`, como en `ComposerInsert`.
 */
export type ComposerNoteInsert = (text: string, images: readonly ComposerImage[], focus: boolean, files?: readonly ComposerFile[]) => boolean;

/** Pone un mensaje del agente como cita y lleva el foco al cuadro ("Responder", hito 67, §6.42). */
export type ComposerReply = (quote: string) => void;

interface ComposerProps {
  connection: AgentConnection;
  /**
   * Lo escrito y sin mandar de cada pestana (§6.29), **fuera del componente**:
   * cambiar de ancho cambia de cascaron (hito 38, §6.25) y el cuadro se vuelve
   * a montar, y desde las mejoras de la 0.4.0 tambien se guarda en el servidor
   * para que sobreviva a cerrar la app. Ver `composer-drafts.ts`.
   */
  drafts: ComposerDrafts;
  terminalId: TerminalId | null;
  /** false si la pestana no tiene CLI corriendo: no hay a quien escribirle. */
  alive: boolean;
  /** Modos nativos de voz declarados por la CLI de esta pestana. */
  nativeVoice?: NativeVoiceCapability | null;
  /** Una pregunta o permiso está abierto en la CLI. Dictado no debe escribir sobre su menú. */
  voiceBlocked?: boolean;
  /**
   * Como se enciende el dictado de la CLI de la pestana si esta apagado, o null
   * si no puede estarlo. Es lo que ofrece su aviso (§5.3.3).
   */
  voiceSetup?: ComposerVoiceSetup | null;
  /** La charla en vivo de la pestana se pidio colgar y sigue abierta, con el microfono prendido (§5.3.3). */
  voiceHangUp?: VoiceHangUpWait | null;
  /** La voz de la CLI abrio el microfono desde este cuadro, o lo cerro (null): el narrador espera mientras (§6.40). */
  onMicrophone?: (open: OpenMicrophone | null) => void;
  /**
   * true si la pestana esta dormida —restaurada y sin proceso— en vez de
   * terminada. Cambia lo que dice el cuadro: una espera que la abras, la otra
   * ya corrio y se murio.
   */
  sleeping?: boolean;
  /**
   * El color del proyecto de la pestana (§6.8), el mismo del subrayado de su
   * pestana. Es el borde del cuadro mientras se escribe: el mensaje va a ese
   * proyecto, y se ve antes de mandarlo. Sin el, el color de acento.
   */
  projectColor?: string;
  /**
   * Que hace la CLI de la pestana. "Detener" se dibuja solo si puede haber
   * algo que detener: trabajando, esperando, o sin estado conocido (una CLI
   * que no lo publica). Libre, el boton no tiene sentido y le quita lugar a
   * "Enviar" en pantallas angostas.
   */
  activity?: TerminalActivity;
  /** Controles extra a la derecha de la barra (modelo, esfuerzo). */
  controls?: JSX.Element;
  /**
   * Controles a la izquierda, antes del hueco (modo de permiso).
   *
   * Estan de ese lado porque se miran **antes** de escribir: el modo decide
   * cuanto puede hacer el agente sin preguntar. Lo de la derecha se elige una
   * vez y se olvida.
   */
  leading?: JSX.Element;
  /**
   * false si la CLI de la pestana no recibe imagenes por ruta: pegar o soltar
   * una lo avisa en vez de dejar una miniatura que no se va a poder mandar.
   */
  imagesAllowed?: boolean;
  /**
   * Por que no se puede mandar ahora, o null. Enviar se apaga y el titulo lo
   * dice; lo escrito se queda y se puede seguir escribiendo.
   *
   * Hoy lo usa una sola cosa: una CLI que no publica su estado con una llamada
   * a herramienta abierta, que puede ser un menu de aprobacion esperando. Ahi
   * un mensaje llegaria como teclas al menu, y el Enter final aprueba.
   */
  blockedReason?: string | null;
  /**
   * Textos que llegaron del servidor para el cuadro de alguna pestana (hito 29:
   * la continuacion de una conversacion que no se manda sola). Se escriben en
   * el borrador de **esa** pestana, este a la vista o no, y nunca se mandan.
   */
  prefills?: readonly ComposerPrefill[];
  /** Ya se escribio ese texto: el espacio de trabajo lo olvida. */
  onPrefillApplied?: (id: number) => void;
  /**
   * Un aviso encima del cuadro, con su ×, o null. Hoy, el de una continuacion:
   * lo que el agente no tiene del contexto de la otra CLI.
   */
  notice?: { text: string; status: string | null } | null;
  onDismissNotice?: () => void;
  /**
   * Se mando algo desde el cuadro de esa pestana. `requestId` es el del envio:
   * el servidor contesta con el si llego a la CLI (§6.30). `queued`: el socket
   * estaba caido y el envio espera en la cola de la conexion.
   */
  onSubmitted?: (terminalId: TerminalId, requestId: string, queued: boolean) => void;
  /**
   * El tamano de letra del hilo, que el cuadro comparte (§6.22). Solo para
   * volver a medir el alto cuando cambia.
   */
  fontSize?: ThreadFontSize;
  /**
   * Donde el cuadro deja su funcion de insertar, para que la llame el arbol de
   * archivos **dentro de su clic** (ver `insertPath`).
   */
  insertRef?: React.MutableRefObject<ComposerInsert | null>;
  /** Donde el cuadro deja su funcion de recibir una nota ("Al cuadro", §6.6.2), para el boton de la nota. */
  noteInsertRef?: React.MutableRefObject<ComposerNoteInsert | null>;
  /** Donde el cuadro deja su funcion de citar, para el "Responder" del hilo (hito 67, §6.42). */
  replyRef?: React.MutableRefObject<ComposerReply | null>;
  /** El nombre de la CLI de la pestana: de quien es el mensaje que se cita. */
  agentLabel?: string;
  /**
   * Sacar de la cola de la CLI lo que espera, para editarlo (§6.35.1): la
   * flecha arriba con el cuadro vacio, como en la CLI. Ausente si no hay nada
   * que sacar o no se puede: la flecha hace lo de siempre.
   */
  onEditQueue?: () => void;
  /**
   * Programar lo escrito (hito 51, §6.39): el reloj de la barra. Ausente si no
   * se ofrece (apagado en Ajustes, o la CLI de la pestana no lo declara), y ahi
   * el reloj no se dibuja. Devuelve true si el pedido salio por el socket en el
   * acto, como un envio.
   */
  onSchedule?: (terminalId: TerminalId, text: string, sendAt: number) => boolean;
  /** La CLI de esta pestana admite `codex queue` y esta trabajando. */
  codexQueueAvailable?: boolean;
  /** Sesion UUID a la que se dirige la cola nativa. */
  codexQueueSessionId?: string | null;
  /**
   * La sugerencia que la CLI de la pestana muestra en gris en su caja (hito 53,
   * §5.3.2), o null. Se pinta en el cuadro vacio sin contar como texto; Tab, o
   * la flechita en una pantalla tactil, la escribe. Ver `composer-suggestion.ts`.
   */
  suggestion?: string | null;
  /**
   * La vista angosta (§6.25, 16-11-2026): Enviar, Detener y la voz van en la
   * barra de abajo y no dentro del cuadro, y sin CLI la barra no se dibuja.
   */
  narrow?: boolean;
}

/** El dictado apagado en la CLI: como se llama, que comandos tiene y por que no se puede encender ahora. */
export interface ComposerVoiceSetup extends VoiceSetupCommands {
  label: string;
  blockedReason: string | null;
  onTurnOn: () => void;
}

/** Donde esta el cursor del cuadro y hasta donde se desplazo, para volver ahi (`DraftView`). */
function readView(element: HTMLTextAreaElement): DraftView {
  return {
    selectionStart: element.selectionStart,
    selectionEnd: element.selectionEnd,
    backward: element.selectionDirection === 'backward',
    scrollTop: element.scrollTop,
  };
}

export function Composer({
  connection,
  drafts,
  terminalId,
  alive,
  nativeVoice = null,
  voiceBlocked = false,
  voiceSetup = null,
  voiceHangUp = null,
  onMicrophone,
  sleeping = false,
  projectColor,
  activity,
  controls,
  leading,
  imagesAllowed = true,
  blockedReason = null,
  prefills,
  onPrefillApplied,
  notice = null,
  onDismissNotice,
  onSubmitted,
  fontSize,
  insertRef,
  noteInsertRef,
  replyRef,
  agentLabel = '',
  onEditQueue,
  onSchedule,
  codexQueueAvailable = false,
  codexQueueSessionId = null,
  suggestion = null,
  narrow = false,
}: ComposerProps): JSX.Element {
  const [text, setText] = useState('');
  /** El mensaje del agente que se esta citando ("Responder", hito 67, §6.42), o null. Uno solo. */
  const [quote, setQuote] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  /** El reloj que abrio el menu de programar, o null con el menu cerrado. */
  const [scheduleAnchor, setScheduleAnchor] = useState<HTMLElement | null>(null);
  const [codexQueuePending, setCodexQueuePending] = useState<ReadonlyMap<string, TerminalId>>(() => new Map());
  const [codexQueueNotice, setCodexQueueNotice] = useState<{
    terminalId: TerminalId;
    result: 'queued' | 'failed' | 'unavailable' | 'not-busy';
  } | null>(null);
  const codexQueueRequests = useRef(new Map<string, TerminalId>());
  const attachments = useComposerAttachments(imagesAllowed);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  // El dictado en curso, pintado encima del cuadro (03-12-2026, §5.3.3): la capa y, dentro, lo dictado.
  const previewRef = useRef<HTMLDivElement | null>(null);
  const previewPartialRef = useRef<HTMLSpanElement | null>(null);
  const touch = useTouch();
  const disabled = terminalId === null || !alive;
  // Hito 53 (§5.3.2): la sugerencia de la CLI se pinta en el cuadro vacio, sin contar como texto.
  const shownSuggestion = visibleSuggestion({
    suggestion,
    text,
    attachments: attachments.items.length,
    disabled: terminalId === null || !alive,
  });
  const shownSuggestionRef = useRef(shownSuggestion);
  shownSuggestionRef.current = shownSuggestion;

  // ---- alto del cuadro ----

  const [maxHeight, setMaxHeight] = useState(() =>
    readStored(TEXTAREA_HEIGHT_KEY, DEFAULT_TEXTAREA_PX, (raw) =>
      parseStoredSize(raw, MIN_TEXTAREA_PX, MAX_TEXTAREA_PX),
    ),
  );
  const [resizing, setResizing] = useState(false);

  /**
   * El cuadro crece con el texto y se detiene en el tope arrastrado.
   *
   * Mientras se arrastra se pinta **al tope**, aunque el texto no llegue. Sin
   * eso el gesto no contesta nada cuando el cuadro esta corto —el tope todavia
   * no se ve— y el divisor parece roto. Al soltar vuelve a ajustarse al
   * contenido, que es lo que hace siempre.
   */
  const resize = useCallback(() => {
    const element = textareaRef.current;
    if (element === null) return;
    element.style.height = 'auto';
    /*
      `scrollHeight` no cuenta el borde, y el alto de la caja si lo cuenta
      (`box-sizing: border-box`). Sin sumarlo le faltaban 2 px al cuadro: con la
      letra normal o la grande el texto desbordaba, y con el cuadro vacio se veia
      la barra de scroll. La barra solo hace falta cuando el texto pasa el tope.
    */
    const border = element.offsetHeight - element.clientHeight;
    /*
      Con la sugerencia pintada (hito 53) el cuadro mide lo que mediria con ella
      escrita: si no, una de dos lineas quedaria cortada en la primera. Se escribe
      y se borra en el acto, sin eventos: el cuadro sigue vacio.
    */
    const ghost = element.value.length === 0 ? shownSuggestionRef.current : null;
    if (ghost !== null) element.value = ghost;
    let needed = element.scrollHeight + border;
    if (ghost !== null) element.value = '';
    /*
      Con un dictado en curso (03-12-2026) el cuadro mide lo que mediria con lo
      dictado ya escrito: la capa que lo pinta tiene su misma letra y sus mismos
      margenes, y aca el cuadro esta encogido, asi que su `scrollHeight` es el de
      su contenido. El cuadro no se toca: lo dictado todavia no esta escrito.
    */
    const preview = previewRef.current;
    if (preview !== null) needed = Math.max(needed, preview.scrollHeight + border);
    const height = resizing ? maxHeight : Math.min(needed, maxHeight);
    element.style.height = `${height}px`;
    element.style.overflowY = needed > height ? 'auto' : 'hidden';
    if (preview !== null) {
      // Lo ultimo dictado queda a la vista, como el cursor de un cuadro en el que se escribe.
      const partial = previewPartialRef.current;
      const padding = Number.parseFloat(window.getComputedStyle(preview).paddingBottom) || 0;
      const bottom = partial === null ? preview.scrollHeight : partial.offsetTop + partial.offsetHeight + padding;
      preview.scrollTop = Math.max(0, Math.ceil(bottom - preview.clientHeight));
    }
  }, [maxHeight, resizing]);

  // La letra del hilo tambien cambia el alto de una linea: se vuelve a medir.
  useEffect(resize, [text, resize, fontSize, shownSuggestion]);

  /*
    El divisor mide contra el borde de **abajo** del cuadro, que no se mueve: el
    cuadro de escritura esta al pie y crece hacia arriba. Entre el divisor y ese
    borde puede haber fichas de adjuntos, asi que el desfase se toma al agarrar
    y se descuenta; sin eso el alto pega un salto en el primer movimiento.
  */
  const anchor = useRef(0);
  const offset = useRef(0);

  const heightDivider = useDragSize({
    min: MIN_TEXTAREA_PX,
    max: MAX_TEXTAREA_PX,
    value: maxHeight,
    measure: useCallback(
      (event: React.PointerEvent<HTMLDivElement>) =>
        anchor.current - event.clientY - offset.current,
      [],
    ),
    onChange: setMaxHeight,
    onCommit: useCallback((value: number) => {
      setResizing(false);
      writeStored(TEXTAREA_HEIGHT_KEY, String(value));
    }, []),
    onStart: useCallback((event: React.PointerEvent<HTMLDivElement>) => {
      const element = textareaRef.current;
      const box = element?.getBoundingClientRect();
      anchor.current = box?.bottom ?? event.clientY;
      offset.current = (box?.bottom ?? event.clientY) - event.clientY - (box?.height ?? 0);
      setResizing(true);
    }, []),
  });

  /*
    Lo escrito y sin enviar pertenece a la pestana donde se escribio.

    El cuadro es uno solo y sobrevive al cambio de pestana, asi que sin esto el
    borrador de una conversacion reaparece en la siguiente y se manda donde no
    era. Se guarda al salir y se restaura al volver: mirar otra pestana no
    cuesta el mensaje que uno estaba redactando. La cita de "Responder" es
    parte de ese mensaje y va con el.

    Los adjuntos viajan en el mismo borrador. Una imagen pegada que se cuela en
    otra conversacion es la misma falla y peor, porque se adjunta sin que se
    note.

    El foco tambien vuelve aca al cambiar de pestana: antes se lo llevaba la
    terminal, que era lo correcto cuando la terminal era la pantalla. Ahora se
    abre una pestana para escribirle algo al agente.
  */
  const shown = useRef<TerminalId | null>(null);

  /*
    El cursor y el scroll de la pestana que llega (0.5.0, `viewToRestore`). Se
    reponen despues de que su texto esta en el cuadro y el cuadro tomo su alto:
    el efecto del alto esta declarado antes que el que los repone, y los dos
    corren en el mismo dibujo. Reponerlos antes de medir los perderia: medir
    achica el cuadro un instante y el navegador recorta el scroll.
  */
  const [viewRequest, setViewRequest] = useState(0);
  const restoreViewSoon = useCallback(() => setViewRequest((count) => count + 1), []);

  // Espejo de lo ultimo escrito. El efecto de abajo no puede depender de
  // `text` ni de `attachments` —cambian en cada tecla— pero necesita su valor
  // actual en el momento de dejar la pestana.
  const writtenRef = useRef(EMPTY_LOCAL_DRAFT);
  writtenRef.current = { text, items: attachments.items, quote };

  const { replace: replaceAttachments } = attachments;

  useEffect(() => connection.onMessage((message) => {
    if (message.type !== 'agent.codexQueueResult') return;
    const pendingTerminalId = codexQueueRequests.current.get(message.requestId);
    if (pendingTerminalId === undefined || pendingTerminalId !== message.terminalId) return;
    codexQueueRequests.current.delete(message.requestId);
    setCodexQueuePending((current) => {
      const next = new Map(current);
      next.delete(message.requestId);
      return next;
    });
    setCodexQueueNotice({ terminalId: message.terminalId, result: message.result });
  }), [connection]);

  /*
    Cada cambio de lo escrito va al borrador de la pestana que se muestra, y de
    ahi al servidor despues de una pausa del teclado (§6.29).

    Va **antes** del efecto de cambio de pestana, a proposito. Al montar, este
    corre primero y no hay pestana a la vista todavia; si corriera despues, en
    la misma pasada veria la pestana nueva con el texto de antes de cargar su
    borrador —vacio— y lo guardaria encima. Al cambiar de pestana no corre:
    `text` todavia no cambio, y corre en la pasada siguiente con lo cargado.
  */
  useEffect(() => {
    const current = shown.current;
    if (current !== null) drafts.put(current, { text, items: attachments.items, quote });
  }, [text, attachments.items, quote, drafts]);

  useEffect(() => {
    const previous = shown.current;
    if (previous === terminalId) return;
    shown.current = terminalId;

    if (previous !== null) {
      drafts.put(previous, writtenRef.current);
      // El cuadro todavia tiene el texto de la que se va: su cursor y su scroll son los de ella.
      const element = textareaRef.current;
      if (element !== null) drafts.rememberView(previous, readView(element));
    }

    const draft = (terminalId === null ? undefined : drafts.get(terminalId)) ?? EMPTY_LOCAL_DRAFT;
    setText(draft.text);
    setQuote(draft.quote);
    replaceAttachments(draft.items);
    restoreViewSoon();

    if (terminalId !== null) textareaRef.current?.focus();
  }, [terminalId, replaceAttachments, drafts, restoreViewSoon]);

  // Al desmontar —cambio de cascaron— lo escrito queda guardado para la vuelta.
  useEffect(
    () => () => {
      const current = shown.current;
      if (current !== null) drafts.put(current, writtenRef.current);
    },
    [drafts],
  );

  /*
    Y donde estaba el cursor, tambien al desmontar. Va en un efecto de layout
    porque su limpieza corre con el cuadro todavia en la pagina; la de un efecto
    comun llega cuando ya no esta.
  */
  useLayoutEffect(
    () => () => {
      const current = shown.current;
      const element = textareaRef.current;
      if (current !== null && element !== null) drafts.rememberView(current, readView(element));
    },
    [drafts],
  );

  useEffect(() => {
    if (viewRequest === 0) return;
    const current = shown.current;
    const element = textareaRef.current;
    if (current === null || element === null) return;
    const view = viewToRestore(element.value.length, drafts.viewOf(current));
    element.setSelectionRange(view.start, view.end, view.direction);
    element.scrollTop = view.scrollTop === 'end' ? element.scrollHeight : view.scrollTop;
  }, [viewRequest, drafts]);

  /*
    Un borrador que llego del servidor (§6.29) para la pestana que se esta
    mirando: lo que se escribio en otra ventana, o la foto al conectar. Solo
    llega si aca no hay nada sin guardar, y trae las imagenes que ya estaban en
    el cuadro, que no viajan: se carga entero.
  */
  useEffect(
    () =>
      drafts.onRestored((restored) => {
        if (restored !== shown.current) return;
        const draft = drafts.get(restored);
        if (draft === undefined) return;
        setText(draft.text);
        setQuote(draft.quote);
        replaceAttachments(draft.items);
        // Sin nada recordado (`restore` lo olvida): el cursor al final y el cuadro abajo.
        restoreViewSoon();
      }),
    [drafts, replaceAttachments, restoreViewSoon],
  );

  /*
    Un texto prellenado (hito 29) va al borrador de su pestana: al cuadro si es
    la que se muestra, y al borrador guardado si no —la pestana nueva de una
    continuacion puede no estar a la vista todavia—. Solo si esta vacio; si no,
    antes de lo escrito y con una linea en blanco (`mergePrefillDraft`). Un
    mensaje que vuelve con su cita la deja en el recuadro (hito 67).

    Va **despues** del efecto de cambio de pestana, a proposito: si los dos
    corren en la misma pasada, la pestana nueva ya quedo a la vista y el texto
    cae en su cuadro, no en el borrador de la anterior.
  */
  const appliedPrefills = useRef(new Set<number>());
  useEffect(() => {
    if (prefills === undefined || prefills.length === 0) return;
    const newId = (): string => crypto.randomUUID();
    for (const prefill of prefills) {
      if (appliedPrefills.current.has(prefill.id)) continue;
      appliedPrefills.current.add(prefill.id);
      // El borrador guardado es el del cuadro tambien para la pestana a la vista: lo anota el efecto de arriba.
      const draft = drafts.get(prefill.terminalId) ?? EMPTY_LOCAL_DRAFT;
      const merged = mergePrefillDraft(draft, prefill, newId);
      drafts.put(prefill.terminalId, merged);
      if (prefill.terminalId === shown.current) {
        setQuote(merged.quote);
        if (prefill.pasted.length === 0) {
          // Sobre lo que haya en el cuadro en ese instante: una tecla entre el dibujo y este efecto no se pierde.
          setText((current) => mergePrefillDraft({ ...draft, text: current }, prefill, newId).text);
          if (prefill.focus) textareaRef.current?.focus();
        } else {
          // Con fichas (hito 49): el texto y las fichas juntos, como un borrador entero.
          setText(merged.text);
          replaceAttachments(merged.items);
        }
      }
      onPrefillApplied?.(prefill.id);
    }
  }, [prefills, onPrefillApplied, drafts, replaceAttachments]);

  /*
    Un dictado (§5.3.3) llega al cuadro de su pestana, en el cursor y como algo
    tecleado, para que Ctrl+Z lo saque. Si esa pestana ya no es la que se muestra
    (se cambio mientras la CLI transcribia), va al final de su borrador.
  */
  const dictated = useCallback(
    (target: TerminalId, spoken: string) => {
      const element = textareaRef.current;
      if (target === shown.current && element !== null && !element.disabled) {
        const inserted = dictationInsertion(element.value, element.selectionStart, element.selectionEnd, spoken);
        element.focus();
        let done = false;
        try {
          done = document.execCommand('insertText', false, inserted);
        } catch {
          done = false;
        }
        if (!done) {
          element.setRangeText(inserted, element.selectionStart, element.selectionEnd, 'end');
          setText(element.value);
        }
        return;
      }
      if (target === shown.current) {
        setText((current) => `${current}${dictationInsertion(current, current.length, current.length, spoken)}`);
        return;
      }
      const draft = drafts.get(target) ?? EMPTY_LOCAL_DRAFT;
      const base = draft.text;
      drafts.put(target, { ...draft, text: `${base}${dictationInsertion(base, base.length, base.length, spoken)}` });
    },
    [drafts],
  );

  // Mantener Espacio: el primer toque ya escribio un espacio, que se quita al arrancar la voz.
  const removeHeldSpace = useCallback((snapshot: SpaceSnapshot) => {
    const element = textareaRef.current;
    if (element === null) return;
    const range = typedSpaceRange(snapshot, element.value, element.selectionStart);
    if (range === null) return;
    element.setSelectionRange(range.from, range.to);
    let done = false;
    try {
      done = document.execCommand('delete');
    } catch {
      done = false;
    }
    if (!done) {
      element.setRangeText('', range.from, range.to, 'end');
      setText(element.value);
    }
  }, []);

  const voice = useComposerVoice({
    connection,
    terminalId,
    disabled,
    nativeVoice,
    blocked: voiceBlocked,
    hangUp: voiceHangUp,
    onDictated: dictated,
    onHeldSpace: removeHeldSpace,
    onTurnOn: voiceSetup?.onTurnOn,
  });
  // Con un dictado en curso (grabando o transcribiendo) lo escrito todavia no esta completo.
  const dictating = voice.dictating;
  const microphone = voice.microphone;
  useEffect(() => {
    if (microphone === null || terminalId === null) return;
    onMicrophone?.({ terminalId, mode: microphone });
    return () => onMicrophone?.(null);
  }, [microphone, onMicrophone, terminalId]);

  /*
    Lo que la CLI lleva transcrito se pinta en el cuadro, en gris, donde va a
    quedar (03-12-2026, §5.3.3): en el cursor, con la misma separacion que usa
    `dictated`. No se escribe en el cuadro: es una capa encima, y asi el texto
    final sigue entrando de una vez y un Ctrl+Z lo saca entero. El cursor se lee
    del cuadro en cada pintada, que es de donde lo va a leer `dictated`; si se
    mueve con la capa puesta, se pinta de nuevo.
  */
  const [, repaintPreview] = useReducer((count: number) => count + 1, 0);
  const previewBox = voice.partial === null ? null : textareaRef.current;
  const preview =
    voice.partial === null
      ? null
      : dictationPreview(
          text,
          previewBox?.selectionStart ?? text.length,
          previewBox?.selectionEnd ?? text.length,
          voice.partial,
        );
  const previewShown = preview !== null;
  // Antes de pintar: si no, la capa se veria un instante recortada, en un cuadro con el alto de antes.
  useLayoutEffect(resize, [resize, preview?.before, preview?.partial, preview?.after]);

  const submit = useCallback(() => {
    if (terminalId === null || blockedReason !== null || dictating) return;

    const folded = attachments.items
      .filter((item): item is Extract<Attachment, { kind: 'text' }> => item.kind === 'text')
      .map((item) => ({ number: item.number, text: item.text }));
    const images = attachments.items
      .filter((item): item is Extract<Attachment, { kind: 'image' }> => item.kind === 'image')
      .map((item) => ({ mediaType: item.mediaType, data: item.base64 }));
    const files = attachments.items
      .filter((item): item is Extract<Attachment, { kind: 'file' }> => item.kind === 'file')
      .map((item) => ({ name: item.name, data: item.base64 }));

    // Una cita sola no es un mensaje: hace falta algo escrito o adjunto.
    if (assembleMessage(folded, text).length === 0 && images.length === 0 && files.length === 0) return;
    const { body, quoteLeft } = composeSubmission(folded, text, quote);

    // `files` solo viaja si hay: sin adjuntos el mensaje es el de siempre. El
    // `requestId` es para saber si llego a la CLI (§6.30).
    const requestId = newSubmitRequestId();
    const sentNow = connection.send({
      type: 'agent.submit',
      terminalId,
      text: body,
      images,
      ...(files.length > 0 ? { files } : {}),
      requestId,
    });
    // Mandado ya no es borrador: el servidor lo borra al recibirlo (§6.29).
    drafts.submitted(terminalId, sentNow, requestId, { text, items: attachments.items, quote: quoteLeft === null ? quote : null });
    setText('');
    // Un comando va solo, y la cita se queda para el mensaje que sigue (hito 67, D7).
    setQuote(quoteLeft);
    attachments.clear();
    onSubmitted?.(terminalId, requestId, !sentNow);
  }, [connection, drafts, terminalId, text, quote, attachments, blockedReason, onSubmitted, dictating]);

  const queueCodex = useCallback(() => {
    if (
      terminalId === null ||
      !codexQueueAvailable ||
      codexQueueSessionId === null ||
      blockedReason !== null ||
      attachments.items.some((item) => item.kind !== 'text')
    ) return;

    const folded = attachments.items
      .filter((item): item is Extract<Attachment, { kind: 'text' }> => item.kind === 'text')
      .map((item) => ({ number: item.number, text: item.text }));
    if (assembleMessage(folded, text).trim().length === 0) return;
    const { body, quoteLeft } = composeSubmission(folded, text, quote);
    if (body.length > CODEX_QUEUE_MAX_TEXT_LENGTH) return;

    const requestId = newSubmitRequestId();
    const sentNow = connection.send({
      type: 'agent.codexQueue',
      terminalId,
      requestId,
      text: body,
    });
    codexQueueRequests.current.set(requestId, terminalId);
    setCodexQueuePending((current) => new Map(current).set(requestId, terminalId));
    setCodexQueueNotice(null);
    drafts.submitted(terminalId, sentNow, requestId, { text, items: attachments.items, quote: quoteLeft === null ? quote : null });
    setText('');
    setQuote(quoteLeft);
    attachments.clear();
  }, [
    terminalId,
    codexQueueAvailable,
    codexQueueSessionId,
    blockedReason,
    attachments,
    text,
    quote,
    connection,
    drafts,
  ]);

  /*
    Programar lo escrito (hito 51, §6.39). Solo texto: con una imagen o un
    archivo el reloj esta apagado. Lo pegado en fichas va dentro del texto,
    igual que al mandar. El cuadro se vacia como al mandar; si el servidor no lo
    acepta, el texto vuelve (`composer.prefill`, `unscheduled`).
  */
  const schedule = useCallback(
    (sendAt: number) => {
      setScheduleAnchor(null);
      if (terminalId === null || onSchedule === undefined) return;
      if (attachments.items.some((item) => item.kind !== 'text')) return;
      const folded = attachments.items
        .filter((item): item is Extract<Attachment, { kind: 'text' }> => item.kind === 'text')
        .map((item) => ({ number: item.number, text: item.text }));
      if (assembleMessage(folded, text).trim().length === 0) return;
      const { body, quoteLeft } = composeSubmission(folded, text, quote);
      const sentNow = onSchedule(terminalId, body, sendAt);
      drafts.submitted(terminalId, sentNow);
      setText('');
      setQuote(quoteLeft);
      attachments.clear();
    },
    [terminalId, onSchedule, attachments, text, quote, drafts],
  );
  const closeSchedule = useCallback(() => setScheduleAnchor(null), []);
  // Otra pestana es otro mensaje: el menu de la anterior no queda abierto.
  useEffect(() => setScheduleAnchor(null), [terminalId]);
  // Apagado en Ajustes (tambien desde otra ventana) con el menu abierto: se va con el reloj.
  const scheduleOffered = onSchedule !== undefined;
  useEffect(() => {
    if (!scheduleOffered) setScheduleAnchor(null);
  }, [scheduleOffered]);

  const interrupt = useCallback(() => {
    if (terminalId === null) return;
    connection.send({ type: 'agent.interrupt', terminalId });
  }, [connection, terminalId]);

  /*
    El cambio de una lista que sigue sola (hito 44), escrito como algo tecleado:
    Ctrl+Z lo saca, y `onChange` avisa como siempre. Si el navegador no lo
    acepta, `setRangeText`, sin deshacer, como el texto pegado de abajo.
  */
  const applyListEdit = useCallback((element: HTMLTextAreaElement, change: ListEdit) => {
    element.setSelectionRange(change.from, change.to);
    let done = false;
    try {
      done =
        change.text.length > 0
          ? document.execCommand('insertText', false, change.text)
          : document.execCommand('delete');
    } catch {
      done = false;
    }
    if (!done) {
      element.setRangeText(change.text, change.from, change.to, 'end');
      setText(element.value);
    }
    element.setSelectionRange(change.caret, change.caret);
  }, []);

  /*
    Escribe la sugerencia de la CLI en el cuadro (hito 53, §5.3.2): Tab, o la
    flechita en una pantalla tactil. Como algo tecleado, para que Ctrl+Z la
    saque; si el navegador no lo acepta, como un texto puesto, sin deshacer.
  */
  const takeSuggestion = useCallback(() => {
    const value = shownSuggestionRef.current;
    const element = textareaRef.current;
    if (value === null || element === null) return;
    element.focus();
    let done = false;
    try {
      done = document.execCommand('insertText', false, value);
    } catch {
      done = false;
    }
    if (!done) setText(value);
  }, []);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      // Mantener Espacio arranca la voz (§5.3.3): sus repeticiones no escriben espacios en el cuadro.
      if (voice.textKeyDown(event)) {
        event.preventDefault();
        return;
      }
      // La sugerencia de la CLI, a la vista en el cuadro vacio: Tab la escribe, como en la CLI.
      if (
        shownSuggestionRef.current !== null &&
        takesSuggestion({
          key: event.key,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          isComposing: event.nativeEvent.isComposing,
        })
      ) {
        event.preventDefault();
        takeSuggestion();
        return;
      }
      // En una pantalla tactil, Enter salta de linea: se manda con el boton (§6.25).
      if (event.key === 'Enter' && enterSubmits(event, touch)) {
        event.preventDefault();
        submit();
        return;
      }
      /*
        Un salto de linea dentro de una lista la sigue (hito 44): `2. ` despues
        de `1. `, y en un item vacio, el fin de la lista. Con el IME a mitad de
        una palabra, Enter confirma la palabra y no se toca.
      */
      if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
        const element = event.currentTarget;
        const change = continueList(element.value, element.selectionStart, element.selectionEnd);
        if (change !== null) {
          event.preventDefault();
          applyListEdit(element, change);
          return;
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        // Con la voz grabando, Esc la cancela: interrumpir al agente seria otra cosa.
        if (voice.cancelListening()) return;
        interrupt();
        return;
      }
      // Con el cuadro vacio no hay linea a la que subir: la flecha saca la cola, como en la CLI.
      if (
        event.key === 'ArrowUp' &&
        onEditQueue !== undefined &&
        !event.shiftKey &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.nativeEvent.isComposing &&
        event.currentTarget.value.length === 0 &&
        attachments.items.length === 0
      ) {
        event.preventDefault();
        onEditQueue();
      }
    },
    [submit, interrupt, touch, applyListEdit, onEditQueue, attachments.items.length, takeSuggestion, voice],
  );

  /*
    La marca de un texto pegado va donde estaba el cursor, reemplazando lo
    seleccionado, como un pegado cualquiera. Se escribe con `insertText` para que
    el navegador la trate como algo tecleado: Ctrl+Z la saca, y `onChange` avisa
    como siempre. Si el navegador no lo acepta, `setRangeText`, sin deshacer.
  */
  const insertReference = useCallback((element: HTMLTextAreaElement, n: number) => {
    const { inserted } = insertPasteReference(element.value, element.selectionStart, element.selectionEnd, n);
    let done = false;
    try {
      done = document.execCommand('insertText', false, inserted);
    } catch {
      done = false;
    }
    if (!done) {
      element.setRangeText(inserted, element.selectionStart, element.selectionEnd, 'end');
      setText(element.value);
    }
  }, []);

  /*
    Una ruta del arbol de archivos (§6.4), sin pasar por el portapapeles: antes
    el boton la copiaba y habia que pegarla, y lo que el usuario tenia copiado
    se perdia. Va donde esta el cursor, como la marca de un texto pegado y con
    `insertText`: Ctrl+Z la saca. Con el cuadro apagado —la pestana sin CLI— no
    se puede escribir ahi: va al final del borrador y espera a que se abra.

    La llama el arbol **dentro de su clic**, no un efecto de aca con un pedido
    en el estado. Probado: desde un efecto, React devolvia el valor viejo al
    cuadro en medio del `insertText` y despues ponia el nuevo a mano, y un
    valor puesto a mano borra lo que Ctrl+Z tenia para deshacer. Adentro de un
    evento pasa lo mismo que con un pegado, que si se deshace.
  */
  const insertPath = useCallback<ComposerInsert>((path, focus) => {
    const element = textareaRef.current;
    if (element === null || element.disabled) {
      setText((current) => insertPathAtCursor(current, current.length, current.length, path).text);
      return;
    }
    const { inserted } = insertPathAtCursor(element.value, element.selectionStart, element.selectionEnd, path);
    let done = false;
    if (focus) {
      // El foco no mueve la seleccion: el texto cae donde estaba el cursor.
      element.focus();
      try {
        done = document.execCommand('insertText', false, inserted);
      } catch {
        done = false;
      }
    }
    if (!done) {
      element.setRangeText(inserted, element.selectionStart, element.selectionEnd, 'end');
      setText(element.value);
    }
  }, []);

  useEffect(() => {
    if (insertRef === undefined) return;
    insertRef.current = insertPath;
    return () => {
      if (insertRef.current === insertPath) insertRef.current = null;
    };
  }, [insertRef, insertPath]);

  /*
    Una nota al cuadro (hito 50, §6.6.2). El texto va al final de lo escrito y no
    donde esta el cursor: es un bloque entero, no una ruta. Se escribe como
    `insertPath` y por lo mismo, dentro del clic del boton de la nota: Ctrl+Z lo
    saca. Las imagenes entran ya leidas y en su orden (`acceptImages`), con los
    topes de un pegado y su aviso si la CLI no las recibe.
  */
  const { acceptImages, acceptStoredFiles } = attachments;
  const insertNote = useCallback<ComposerNoteInsert>(
    (noteText, images, focus, files = []) => {
      if (!acceptStoredFiles(files)) return false;
      const element = textareaRef.current;
      if (element === null || element.disabled) {
        setText((current) => {
          const insertion = noteTextInsertion(current, noteText);
          return insertion === null ? current : current.slice(0, insertion.from) + insertion.inserted;
        });
      } else {
        const insertion = noteTextInsertion(element.value, noteText);
        if (insertion !== null) {
          element.setSelectionRange(insertion.from, element.value.length);
          let done = false;
          if (focus) {
            element.focus();
            try {
              done = document.execCommand('insertText', false, insertion.inserted);
            } catch {
              done = false;
            }
          }
          if (!done) {
            element.setRangeText(insertion.inserted, insertion.from, element.value.length, 'end');
            setText(element.value);
          }
        }
      }
      acceptImages(images);
      return true;
    },
    [acceptImages, acceptStoredFiles],
  );

  useEffect(() => {
    if (noteInsertRef === undefined) return;
    noteInsertRef.current = insertNote;
    return () => {
      if (noteInsertRef.current === insertNote) noteInsertRef.current = null;
    };
  }, [noteInsertRef, insertNote]);

  /*
    "Responder" en un mensaje del hilo (hito 67, §6.42): lo pone como cita y deja
    el cursor en el cuadro, listo para escribir. Una cita nueva reemplaza a la
    que habia. Sin CLI el cuadro esta apagado y el foco no entra: la cita queda
    puesta y espera a que se abra, como una nota.
  */
  const reply = useCallback<ComposerReply>((quoted) => {
    setQuote(quoted);
    const element = textareaRef.current;
    if (element === null) return;
    element.focus();
    /*
      Con el foco ya puesto, `focus` no hace nada, y si hay algo seleccionado en
      el hilo lo que se teclea no entra: el cursor sigue alla. Volver a poner la
      seleccion del cuadro lo trae.
    */
    element.setSelectionRange(element.selectionStart, element.selectionEnd);
  }, []);

  useEffect(() => {
    if (replyRef === undefined) return;
    replyRef.current = reply;
    return () => {
      if (replyRef.current === reply) replyRef.current = null;
    };
  }, [replyRef, reply]);

  const onPaste = useCallback(
    (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
      if (event.clipboardData === null) return;
      // Solo se intercepta lo que no cabe en el cuadro. Un pegado corriente lo
      // sigue haciendo el navegador, con su deshacer y su cursor.
      const result = attachments.acceptPaste(event.clipboardData, referencedPasteNumbers(event.currentTarget.value));
      if (!result.consumed) return;
      event.preventDefault();
      if (result.pastedNumber !== null) insertReference(event.currentTarget, result.pastedNumber);
    },
    [attachments, insertReference],
  );

  // Quitar la ficha de un texto pegado borra tambien su marca: no puede quedar
  // nombrando un texto que ya no se manda.
  const removeAttachment = useCallback(
    (item: Attachment) => {
      attachments.remove(item.id);
      if (item.kind === 'text') setText((current) => removePasteReferences(current, item.number));
    },
    [attachments],
  );

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Una ficha de texto que se vacio al editarla no se manda: sola, no habilita Enviar. Una cita sola, tampoco.
  const hasSomething =
    text.trim().length > 0 ||
    attachments.items.some((item) => item.kind !== 'text' || item.text.trim().length > 0);
  // Enviar solo aparece con algo para enviar; Detener, con el agente trabajando.
  const { showStop, showSend } = composerButtons({ alive, activity, hasSomething });
  /*
    El lugar que el cuadro le deja al texto a la derecha sale de los botones que
    pueden aparecer, no de los que se ven: asi no salta al escribir la primera letra.
  */
  const fieldSlots = actionSlots({
    voiceButtons: voice.available ? voice.controls.length : 0,
    stop: showStop,
    suggestion: shownSuggestion !== null,
  });

  // Pasado el tope, lo escrito no se guarda para el proximo arranque (§6.29), y se dice.
  const tooLongToKeep = draftTooLong({ text, items: attachments.items, quote });
  // El reloj (hito 51): solo texto, y algo escrito. El titulo dice por que esta apagado.
  const withFiles = attachments.items.some((item) => item.kind !== 'text');
  const scheduleBlocked = withFiles
    ? t('scheduled.composer.onlyText')
    : !hasSomething
      ? t('scheduled.composer.empty')
      : null;
  const queuePendingForTab = terminalId !== null && [...codexQueuePending.values()].includes(terminalId);
  const queueTextOnly = attachments.items.some((item) => item.kind !== 'text');
  // El tope de la cola de Codex cuenta tambien la cita, que sale con el mensaje.
  const queueBody = composeSubmission(
    attachments.items
      .filter((item): item is Extract<Attachment, { kind: 'text' }> => item.kind === 'text')
      .map((item) => ({ number: item.number, text: item.text })),
    text,
    quote,
  ).body;
  const queueBlocked = queueTextOnly
    ? t('composer.codexQueue.textOnly')
    : queueBody.length > CODEX_QUEUE_MAX_TEXT_LENGTH
      ? t('composer.codexQueue.tooLong', { max: CODEX_QUEUE_MAX_TEXT_LENGTH })
      : blockedReason;
  const queueNoticeText = codexQueueNotice?.terminalId !== terminalId
    ? null
    : codexQueueNotice.result === 'queued'
      ? t('composer.codexQueue.queued')
      : codexQueueNotice.result === 'not-busy'
        ? t('composer.codexQueue.notBusy')
        : codexQueueNotice.result === 'unavailable'
          ? t('composer.codexQueue.unavailable')
          : t('composer.codexQueue.failed');

  /*
    Sugerencia, Detener, la voz y Enviar (16-11-2026: fuera del cuadro, en las
    dos vistas).
  */
  const fieldActions = (
    <>
      {/*
        Como se usa la sugerencia (hito 53): con un teclado, Tab, y se dice
        con la tecla dibujada; en una pantalla tactil no hay Tab, y va la
        flechita, que no le quita el foco al cuadro.
      */}
      {shownSuggestion !== null &&
        (touch ? (
          <button
            className="composer-icon composer-suggestion-use"
            onMouseDown={(event) => event.preventDefault()}
            onClick={takeSuggestion}
            title={t('composer.suggestion.use')}
            aria-label={t('composer.suggestion.use')}
          >
            <span aria-hidden="true">↗</span>
          </button>
        ) : (
          <kbd className="composer-suggestion-key" title={t('composer.suggestion.keyTitle')}>
            {t('composer.suggestion.key')}
          </kbd>
        ))}
      {showStop && (
        <button
          className="composer-icon composer-stop"
          onClick={interrupt}
          disabled={disabled}
          title={t('composer.stopTitle')}
          aria-label={t('composer.stop')}
        >
          <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
            <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
          </svg>
        </button>
      )}
      {voice.available &&
        voice.controls.map((control) => (
          <button
            key={control.mode}
            className={`composer-icon composer-voice-button${control.active || control.ending ? ' is-active' : ''}${control.busy ? ' is-busy' : ''}`}
            disabled={control.disabled}
            aria-label={
              control.active
                ? t('composer.voice.stop')
                : control.ending
                  ? t('composer.voice.hangingUp')
                  : control.busy
                    ? t('composer.voice.transcribing')
                    : control.mode === 'dictation'
                      ? t('composer.voice.dictate')
                      : t(control.bySpace ? 'composer.voice.live' : 'composer.voice.liveButton')
            }
            aria-pressed={control.active}
            aria-busy={control.busy}
            title={
              control.ending
                ? t('composer.voice.hangingUp')
                : control.busy
                  ? t('composer.voice.transcribing')
                  : control.active
                    ? t('composer.voice.stop')
                    : voiceBlocked && control.mode === 'dictation'
                      ? t('composer.voice.blocked')
                      : control.hold
                        ? t('composer.voice.hold')
                        : t(control.bySpace ? 'composer.voice.live' : 'composer.voice.liveButton')
            }
            {...control.props}
          >
            {control.mode === 'live' ? (
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                <path d="M5 10v4M9.5 4v16M14 7v10M18.5 10v4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                <rect x="9" y="3" width="6" height="12" rx="3" fill="none" stroke="currentColor" strokeWidth="2" />
                <path d="M5.5 11.5v.5a6.5 6.5 0 0 0 13 0v-.5M12 18.5V22m-4 0h8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            )}
          </button>
        ))}
      {showSend && (
        <button
          className="composer-icon composer-send"
          onClick={submit}
          disabled={disabled || !hasSomething || blockedReason !== null || dictating}
          title={blockedReason ?? t('composer.sendTitle')}
          aria-label={t('composer.send')}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <path
              d="M12 19V5M5.5 11.5 12 5l6.5 6.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}
    </>
  );

  /*
    Los botones, en la barra de abajo y a la derecha. Reservan el lugar de los
    que pueden aparecer (`actionSlots`): Enviar no corre a los demas al aparecer.
  */
  const barActions = (
    <div className="composer-bar-actions" style={{ '--composer-slots': fieldSlots } as React.CSSProperties}>
      {fieldActions}
    </div>
  );

  // Lo que se agrega al mensaje o cambia como sale: adjuntar, programar y la cola de Codex.
  const barTools = (
    <>
      <button
        className="icon-button composer-attach"
        onClick={() => fileInputRef.current?.click()}
        disabled={disabled}
        title={t('composer.attachTitle')}
        aria-label={t('composer.attach')}
      >
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
          <path
            d="M21.4 11.1 12.3 20.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {/*
        Programar el envio (hito 51, §6.39), al lado del clip: es otra forma de
        mandar lo escrito. Solo si se ofrece (Ajustes y la CLI de la pestana).
      */}
      {onSchedule !== undefined && (
        <button
          className={`icon-button composer-schedule${scheduleAnchor !== null ? ' composer-schedule-open' : ''}`}
          onClick={(event) => {
            const button = event.currentTarget;
            setScheduleAnchor((current) => (current === null ? button : null));
          }}
          disabled={disabled || scheduleBlocked !== null}
          title={scheduleBlocked ?? t('scheduled.composer.title')}
          aria-label={t('scheduled.composer.label')}
          aria-haspopup="dialog"
          aria-expanded={scheduleAnchor !== null}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" strokeWidth="2" />
            <path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}
      {codexQueueAvailable && (
        <button
          className={`icon-button composer-codex-queue${queuePendingForTab ? ' composer-codex-queue-pending' : ''}`}
          onClick={queueCodex}
          disabled={disabled || !hasSomething || queueBlocked !== null || queuePendingForTab}
          title={queuePendingForTab ? t('composer.codexQueue.pending') : queueBlocked ?? t('composer.codexQueue.label')}
          aria-label={queuePendingForTab ? t('composer.codexQueue.pending') : t('composer.codexQueue.label')}
        >
          {queuePendingForTab ? '…' : '↳'}
        </button>
      )}
      {queueNoticeText !== null && <span className="composer-codex-queue-status" aria-live="polite">{queueNoticeText}</span>}
      {scheduleAnchor !== null && <ScheduleMenu anchor={scheduleAnchor} onPick={schedule} onClose={closeSchedule} />}
    </>
  );

  return (
    <div
      className={`composer${dragging ? ' composer-dragging' : ''}`}
      style={projectColor === undefined ? undefined : ({ '--composer-accent': projectColor } as React.CSSProperties)}
      onDragOver={(event) => {
        if (Array.from(event.dataTransfer.types).includes('Files')) {
          event.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        attachments.acceptFiles(event.dataTransfer.files);
      }}
    >
      {/*
        El borde de arriba es el tirador del alto. Esta siempre, no solo cuando
        el texto desborda: un tirador que aparece y desaparece es un blanco
        movil justo debajo del mouse. Es el mismo gesto que los otros tres
        divisores de la ventana, y por eso comparte `useDragSize`.
      */}
      <div
        className="hdivider composer-divider"
        {...heightDivider}
        title={t('composer.resizeTitle')}
      />

      {notice !== null && (
        <div className="handoff-notice" role="status">
          <span className="handoff-notice-text">
            {notice.text}
            {notice.status !== null && <span className="handoff-notice-status">{notice.status}</span>}
          </span>
          {onDismissNotice !== undefined && (
            <button className="icon-button" onClick={onDismissNotice} title={t('common.dismissNotice')}>
              ×
            </button>
          )}
        </div>
      )}

      {attachments.problem !== null && (
        <div className="composer-problem">
          <span>{attachments.problem}</span>
          <button className="icon-button" onClick={attachments.dismissProblem} title={t('common.close')}>
            ×
          </button>
        </div>
      )}

      {tooLongToKeep && (
        <div className="composer-problem" role="status">
          <span>{t('composer.problem.draftTooLong')}</span>
        </div>
      )}

      {/* La charla que se pidio colgar y sigue: se queda hasta que cuelgue, sin una x. El microfono esta abierto. */}
      {voiceHangUp !== null && (
        <div className="composer-problem composer-voice-notice" role="alert">
          <span className="composer-voice-notice-text">
            {t(voiceHangUp === 'prompt' ? 'composer.voice.hangUpPrompt' : 'composer.voice.hangUpStuck')}
          </span>
        </div>
      )}

      {/*
        Un dictado que no llego al cuadro, o una charla que termino sola. "Mantén
        pulsado", "ya se le pidió" y "terminó" no son fallos: van con el acento,
        como el aviso de una continuacion.
      */}
      {voice.notice !== null && (
        <div
          className={`${voice.notice === 'short' || voice.notice === 'asked' || voice.notice === 'ended' ? 'handoff-notice' : 'composer-problem'} composer-voice-notice`}
          role="status"
        >
          <span className="composer-voice-notice-text">
            {voice.notice === 'empty'
              ? t('composer.voice.noSpeech')
              : voice.notice === 'kept'
                ? t('composer.voice.kept')
                : voice.notice === 'short'
                  ? t('composer.voice.hold')
                  : voice.notice === 'ended'
                    ? t('composer.voice.ended')
                    : voice.notice === 'off'
                      ? t('composer.voice.off', { label: voiceSetup?.label ?? '' })
                      : t('composer.voice.asked', { label: voiceSetup?.label ?? '', command: voiceSetup?.language ?? '' })}
          </span>
          {voice.notice === 'off' && voiceSetup !== null && (
            <button
              className="link-button"
              onClick={voice.turnOn}
              disabled={voiceSetup.blockedReason !== null}
              title={voiceSetup.blockedReason ?? t('composer.voice.turnOnTitle', { command: voiceSetup.turnOn })}
            >
              {t('composer.voice.turnOn')}
            </button>
          )}
          <button className="icon-button" onClick={voice.dismissNotice} title={t('common.close')}>
            ×
          </button>
        </div>
      )}

      {/* Encima de todo lo que se contesta, como se va a ver en el hilo. */}
      {quote !== null && (
        <ComposerQuote
          who={agentLabel}
          quote={quote}
          onRemove={() => {
            setQuote(null);
            textareaRef.current?.focus();
          }}
        />
      )}

      {attachments.items.length > 0 && (
        <div className="composer-chips">
          {attachments.items.map((item) => (
            <AttachmentChip
              key={item.id}
              item={item}
              onRemove={() => removeAttachment(item)}
              onEdit={(value) => attachments.updateText(item.id, value)}
              onDoneEditing={() => textareaRef.current?.focus()}
            />
          ))}
        </div>
      )}

      {/*
        El cuadro es todo del texto: Enviar, Detener y la voz van en la barra de
        abajo, a la derecha (16-11-2026; hasta ahi eran iconos dentro del
        cuadro y le quitaban 34 px de ancho por boton).
      */}
      <div className="composer-field">
      <textarea
        ref={textareaRef}
        className="composer-input"
        value={text}
        rows={1}
        /*
          El placeholder dice que va aca, no como se usa el teclado. Listaba
          "Enter envia, Shift+Enter salta de linea" y es el mismo caso del
          cartel de atajos de mas abajo: se aprende la primera vez y despues
          ocupa la unica linea que tiene el cuadro cuando esta vacio. Los dos
          siguen en el dialogo del boton `?`.
        */
        placeholder={
          // La sugerencia de la CLI va donde va la ayuda: en gris, y el cuadro sigue vacio (hito 53).
          shownSuggestion !== null
            ? shownSuggestion
            : !disabled
              ? t('composer.placeholder.ready')
              : sleeping
                ? t('composer.placeholder.sleeping')
                : t('composer.placeholder.ended')
        }
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        onKeyUp={voice.textKeyUp}
        onBlur={voice.textBlur}
        onPaste={onPaste}
        // Con el dictado pintado, mover el cursor mueve tambien donde se pinta.
        onSelect={previewShown ? repaintPreview : undefined}
        spellCheck={false}
      />
      {/*
        El dictado en curso (03-12-2026, §5.3.3): tapa el cuadro por dentro del
        borde y pinta lo mismo que hay escrito, con lo dictado en gris donde va
        a quedar. No recibe el mouse ni el teclado: el cuadro sigue siendo el de
        abajo. El espacio sin ancho del final guarda la linea de un salto final,
        que un cuadro de texto cuenta y una capa no.
      */}
      {preview !== null && (
        <div className="composer-dictation" ref={previewRef} aria-hidden="true">
          {preview.before}
          <span className="composer-dictation-partial" ref={previewPartialRef}>
            {preview.partial}
          </span>
          {preview.after}
          {'\u200b'}
        </div>
      )}
      </div>

      {/*
        Sin cartel de atajos.

        Estaba aca abajo listando Enter, Shift+Enter y Ctrl+V, y ocupaba una
        fila permanente para algo que se aprende la primera vez y despues es
        ruido. Los tres siguen documentados en el dialogo del boton `?`, que es
        donde se busca un atajo cuando de verdad hace falta.
      */}
      {/*
        La barra (16-11-2026): a la izquierda, lo que se agrega al mensaje con el
        modo, y el modelo con el esfuerzo; a la derecha, los botones. En la PC
        los dos grupos van en una fila, y si no caben el segundo baja; en la
        vista angosta van siempre en dos filas. Los botones se centran en el
        alto de las filas. En la vista angosta, sin CLI la barra no se dibuja:
        todo estaria apagado, y la de "Abrir CLI" de arriba ya dice que hacer.
      */}
      {!(narrow && disabled) && (
        <div className="composer-bar">
          {/*
            Adjuntar (hito 33, §6.21). El gesto ya existia —soltar o pegar— pero
            sin un boton no se encuentra. El `<input>` va escondido y se vacia
            despues de cada eleccion: si no, elegir dos veces el mismo archivo no
            dispara `change` la segunda.
          */}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              if (event.target.files !== null) attachments.acceptFiles(event.target.files);
              event.target.value = '';
            }}
          />
          <div className="composer-bar-rows">
            <div className="composer-bar-row">
              {barTools}
              {leading}
            </div>
            {controls !== undefined && <div className="composer-bar-row composer-bar-controls">{controls}</div>}
          </div>
          {barActions}
        </div>
      )}
    </div>
  );
}

interface AttachmentChipProps {
  item: Attachment;
  onRemove: () => void;
  /** El texto nuevo de un texto pegado, editado en su ficha. */
  onEdit: (text: string) => void;
  /** Se cerro la ficha con Esc: el foco vuelve al cuadro. */
  onDoneEditing: () => void;
}

function AttachmentChip({ item, onRemove, onEdit, onDoneEditing }: AttachmentChipProps): JSX.Element {
  const [open, setOpen] = useState(false);

  if (item.kind === 'image') {
    /*
      La miniatura mide 56 px de alto: alcanza para saber cual es, no para
      leerla. El clic la abre entera en el visor, que va superpuesto y no en el
      sitio — agrandar la ficha empujaria hacia abajo el texto que uno esta
      escribiendo.
    */
    const label = `${item.name} · ${formatBytes(item.bytes)}`;
    return (
      <figure className="chip chip-image" title={label}>
        <img src={item.dataUrl} alt={item.name} onClick={() => setOpen(true)} />
        <button className="chip-remove" onClick={onRemove} title={t('composer.chip.remove')}>
          ×
        </button>
        {open && (
          <ImageViewer src={item.dataUrl} caption={label} onClose={() => setOpen(false)} />
        )}
      </figure>
    );
  }

  if (item.kind === 'file') {
    // Sin desplegable: un PDF o un .docx no tienen primeras lineas que mostrar.
    return (
      <div className="chip chip-text chip-file" title={`${item.name} · ${formatBytes(item.bytes)}`}>
        <span className="chip-toggle chip-file-label">
          <span className="chip-icon">▤</span>
          <span className="chip-file-name">{item.name}</span>
          <span className="chip-file-size">{formatBytes(item.bytes)}</span>
        </span>
        <button className="chip-remove" onClick={onRemove} title={t('composer.chip.remove')}>
          ×
        </button>
      </div>
    );
  }

  /*
    Abierta, la ficha es un cuadro editable con el texto entero (hito 35): lo
    que se cambia ahi es lo que se manda. Enter es un salto de linea, no un
    envio, y Esc cierra la ficha sin interrumpir al agente — el Esc que
    interrumpe es el del cuadro de escritura.
  */
  return (
    <div className={`chip chip-text${open ? ' chip-open' : ''}`}>
      <button
        className="chip-toggle"
        onClick={() => setOpen((value) => !value)}
        title={t('composer.chip.editHint')}
        aria-expanded={open}
      >
        <span className="chip-icon">¶</span>
        {pastedChipLabel(item.number, item.lines)}
        <span className="chip-chevron">{open ? '▾' : '▸'}</span>
      </button>
      <button className="chip-remove" onClick={onRemove} title={t('composer.chip.remove')}>
        ×
      </button>
      {open && (
        <textarea
          className="chip-editor"
          value={item.text}
          onChange={(event) => onEdit(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            setOpen(false);
            onDoneEditing();
          }}
          aria-label={t('composer.chip.editorLabel', { number: item.number })}
          spellCheck={false}
          autoFocus
        />
      )}
    </div>
  );
}
