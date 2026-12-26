/**
 * Como se le escribe a la pty desde fuera del teclado.
 *
 * Todo lo que manda el cuadro de escritura pasa por aca. Es el unico lugar del
 * proyecto que sabe de secuencias de escape, y esta separado justamente para
 * que nadie mas las escriba a mano.
 *
 * ---
 *
 * **El texto va dentro de un pegado, no tecleado.** `ESC[200~ … ESC[201~` es el
 * *bracketed paste* de toda la vida, y la CLI lo activa al arrancar (declara
 * `ESC[?2004h`). Que sea un pegado y no una escritura cambia dos cosas, las dos
 * medidas contra la CLI 2.1.257 y las dos imprescindibles:
 *
 *  1. **Los saltos de linea son texto.** Un `\n` suelto tecleado envia el
 *     mensaje; dentro del pegado se queda como salto. Es lo que hace posible
 *     que `Shift+Enter` exista.
 *  2. **`@` no abre el autocompletado.** Tecleado caracter por caracter, `@red`
 *     despliega el selector de archivos del TUI y las teclas siguientes navegan
 *     ese menu en vez de escribir. Pegado, entra como texto plano. Verificado
 *     con las dos formas sobre la misma sesion.
 *
 * El `\r` que envia va **fuera** del pegado, despues del cierre. Con Claude
 * Code se escribe todo junto en un solo write: la pty es un flujo ordenado de
 * bytes y la CLI lo procesa en orden, asi que no hay carrera que sincronizar —
 * comprobado mandando tres lineas y un Enter en la misma llamada.
 *
 * No toda CLI lo consume asi. Por eso un envio se arma en **piezas**
 * (`buildSubmissionWrites`) y es cada adaptador el que declara cuantas y con
 * que separacion (`AgentInput` en `agents/adapter.ts`).
 */

import {
  PERMISSION_MODE_CYCLE,
  cycleDistance,
  replyQuoteStart,
  serverText,
  type ImageReferenceStyle,
  type PermissionCycleCapability,
  type PermissionMode,
  type ServerText,
  type TerminalActivity,
} from '@agent-workbench/shared';
import type { ForceSendMethod, QuestionAnswerOutcome } from './agents/adapter.js';

/** DECSET 2004. La CLI lo activa sola al arrancar. */
const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

/**
 * Shift+Tab. Cicla el modo de permiso de la CLI.
 *
 * Es `CSI Z` —el "tab hacia atras" de toda la vida—, no una secuencia propia
 * de la CLI. Verificado contra la 2.1.260: cada pulsacion mueve un lugar en el
 * ciclo `auto -> default -> acceptEdits -> plan`. Con una CLI cuyo ciclo no es
 * siempre el mismo la manda de a una `mode-cycle.ts`, mirando la pantalla.
 */
export const SHIFT_TAB = '\x1b[Z';

/** Lo que envia el mensaje. `\r`, no `\n`: es lo que manda una terminal. */
const SUBMIT = '\r';

/**
 * La tecla Fin, como la manda una terminal. Va delante del Enter en la CLI que
 * lo declara (`endBeforeSubmit`, hito 35): en Windows, ConPTY la convierte en
 * la tecla Fin de verdad (medido, igual que `ESC[4~` y `ESC O F`).
 */
const END_KEY = '\x1b[F';

/** Esc. Interrumpe lo que la CLI este haciendo. */
export const INTERRUPT = '\x1b';

/**
 * Ctrl+C. Vacia el editor de la CLI que declara `queuedSubmits` (hito 43).
 *
 * No es una interrupcion: con Pi, medido, borra lo que haya en su editor y no
 * la cierra, y con el editor vacio no hace nada. **Dos seguidos si la cierran**
 * (a menos de 500 ms), y por eso quien la manda la separa de cualquier otra,
 * tambien de las que teclee el usuario (`queued-submits.ts`).
 */
export const CLEAR_EDITOR = '\x03';

/**
 * Lo que fuerza que el agente lea ya lo que espera en la cola de la CLI (hito
 * 45, §6.35), en la CLI que tiene una tecla para eso. La que no la tiene
 * (`interrupt-and-resend`) no pasa por aca: se detiene como con Detener.
 *
 *  - `ctrl-x-ctrl-s`: Claude Code, "ctrl+x ctrl+s to send now". Medido con la
 *    2.1.301: las dos teclas en un solo write funcionan (§4.4.3).
 *  - `alt-m`: Antigravity, "(alt+m to send immediately)". Alt es un Esc delante
 *    de la letra, y en un solo write ConPTY lo entrega como Alt+M (medido con la
 *    1.3.6, §12.13). Partido en dos, el Esc solo interrumpiria el turno.
 */
export function buildForceSendKeys(method: Exclude<ForceSendMethod, 'interrupt-and-resend'>): string {
  return method === 'ctrl-x-ctrl-s' ? '\x18\x13' : '\x1bm';
}

/**
 * Tope de lo que se acepta en un envio.
 *
 * No es un limite de la CLI —pega archivos enteros sin quejarse— sino una
 * defensa: el mensaje llega por el socket y termina en el stdin de un proceso.
 */
export const MAX_SUBMIT_CHARS = 200_000;

/**
 * Deja el texto en condiciones de viajar dentro de un pegado.
 *
 * El orden de los reemplazos importa y no es cosmetico:
 *
 *  - Primero se quitan los delimitadores de pegado que pudiera traer el texto.
 *    Si no, un usuario que pega la cadena `ESC[201~` cierra el pegado a mitad y
 *    el resto de su propio texto se interpreta como teclas.
 *  - Despues los CRLF, porque un `\r` suelto adentro del pegado **envia**: el
 *    mensaje saldria partido en pedazos, uno por linea.
 *  - Al final el resto de los caracteres de control, que en una terminal no son
 *    texto sino ordenes. Se conservan `\n` y `\t`, que si lo son.
 */
export function sanitizeForPaste(text: string): string {
  return text
    .replace(/\x1b\[20[01]~/g, '')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

/**
 * Referencia a un archivo para que la CLI lo adjunte.
 *
 * Las comillas no son opcionales: sin ellas, una ruta con espacios
 * —`C:\Users\Jane Doe\...`, que es de lo mas comun en Windows— se corta en el
 * primer espacio. Verificado que `@"<ruta con espacios>"` adjunta bien.
 *
 * La forma la declara cada CLI (`imagesByPath`). Hoy hay una sola, y por eso el
 * estilo tiene valor por omision.
 */
export function fileReference(
  absolutePath: string,
  style: ImageReferenceStyle = 'at-quoted',
): string {
  /*
    El respaldo no es decorativo: `rutas.map(fileReference)` le pasa el indice
    como segundo argumento, y sin esto cada ruta saldria como `undefined`.
  */
  const build = IMAGE_REFERENCE_BUILDERS[style] ?? IMAGE_REFERENCE_BUILDERS['at-quoted'];
  return build(absolutePath);
}

/** Una entrada por estilo: agregar uno a `ImageReferenceStyle` sin su forma no compila. */
const IMAGE_REFERENCE_BUILDERS: Record<ImageReferenceStyle, (absolutePath: string) => string> = {
  'at-quoted': (absolutePath) => `@"${absolutePath}"`,
  // La ruta sola: la CLI adjunta si el pegado entero es la ruta de una imagen.
  // Sin comillas, porque las comillas harian que ya no lo fuera.
  'bare-path-paste': (absolutePath) => absolutePath,
  // Una linea por imagen, en ingles como todo lo que se le dice a una CLI: la
  // CLI no adjunta nada y el modelo abre la ruta con su herramienta de lectura.
  'quoted-path-line': (absolutePath) => `Attached image: "${absolutePath}"`,
};

/**
 * Como se separan las referencias a imagenes entre si y del texto, cuando van
 * todas en el mismo pegado. `at-quoted` las pone en la misma linea, como
 * siempre; `quoted-path-line`, cada una en la suya y el texto debajo.
 */
const IMAGE_REFERENCE_SEPARATORS: Partial<Record<ImageReferenceStyle, string>> = {
  'quoted-path-line': '\n',
};

// ---------------------------------------------------------------------------
// Respuestas a una pregunta de eleccion
// ---------------------------------------------------------------------------

/** Avanza a la solapa siguiente del menu de preguntas. */
const TAB = '\t';

/**
 * Espera entre una pulsacion y la siguiente al responder el menu.
 *
 * **No es prudencia: sin esto no funciona.** Medido contra la CLI 2.1.259 sobre
 * la misma pregunta, mandando `1` `3` Tab `2` `1`:
 *
 * | Separacion | Resultado |
 * |---|---|
 * | todas en un write | el menu se queda a mitad y no responde nada |
 * | 80 ms | responde las dos preguntas y envia |
 *
 * Es la diferencia con un mensaje del cuadro de escritura, que si va en un solo
 * write (§5.3): alla el flujo es *texto* y la CLI lo consume entero; aca son
 * teclas que mueven un menu, y cada una tiene que caer sobre el estado que
 * dejo la anterior. 120 ms deja margen sobre lo medido sin que se note: cinco
 * pulsaciones son poco mas de medio segundo.
 */
export const ANSWER_KEY_INTERVAL_MS = 120;

/**
 * Enter. Confirma el texto de una respuesta libre dentro del menu, y envia una
 * sola pregunta de opcion multiple.
 *
 * Es el mismo byte que `SUBMIT` y esta aparte a proposito: alla envia un
 * mensaje, aca cierra la edicion de una opcion. Que coincidan es del terminal,
 * no de la CLI.
 */
const CONFIRM = '\r';

/**
 * Una respuesta libre: el usuario escribio en vez de elegir.
 *
 * La opcion `Type something` que la CLI agrega al final del menu (§5.5.2). El
 * texto viaja como pegado, igual que un mensaje del cuadro de escritura, para
 * que un salto de linea no lo envie a la mitad.
 */
export interface FreeTextAnswer {
  readonly kind: 'free';
  readonly text: string;
}

/** Lo elegido en una pregunta: indices de opciones, o texto propio. */
export type AnswerSelection = readonly number[] | FreeTextAnswer;

function isFreeText(value: AnswerSelection): value is FreeTextAnswer {
  return !Array.isArray(value) && (value as FreeTextAnswer).kind === 'free';
}

/**
 * Traduce lo elegido en el chat a las teclas que responden el menu de la CLI.
 *
 * **Esto es lo unico del proyecto que escribe a ciegas en un TUI con estado**, y
 * por eso las reglas de aca no se dedujeron: se midieron lanzando la CLI en una
 * pty, pintando su pantalla y leyendo el `toolUseResult` que quedaba en el
 * JSONL. La tabla es de la **2.1.260**, remedida entera en el hito 16 porque el
 * menu cambio: ahora trae dos opciones mas que la CLI agrega sola.
 *
 * | Caso | Teclas | Resultado |
 * |---|---|---|
 * | 1 pregunta simple | `2` | elige y **envia**, sin pantalla de resumen |
 * | 2 preguntas simples | `1` `2` | queda en `1. Submit answers`: **falta el `1`** |
 * | 3 preguntas simples | `1` `1` `2` `1` | las tres y envia |
 * | 1 pregunta multiSelect | `1` `3` Tab | queda en `1. Submit answers`: falta el Enter |
 * | respuesta libre (1 pregunta) | `3` + texto + Enter | envia |
 * | respuesta libre (1ª de 2) | `3` + texto + Enter, `1`, `1` | las dos y envia |
 *
 * Remedida con la 2.1.309 el 23-10-2026 (§5.5.4): todo igual, menos la
 * respuesta libre en una de opcion multiple. Ahi el numero de `Type something`
 * solo marca su casilla, sin abrir la edicion: el texto pegado se pierde y el
 * Enter marca la opcion que tenga el cursor. `1` + `4` + texto + Enter + Tab +
 * `1` envio "Servidor", la primera. No hay secuencia que sirva, y no se manda nada.
 *
 * **Y con el menu nuevo** el 26-12-2026, de la 2.1.351 a la 2.1.358 (§5.5.4):
 * todo igual, menos una sola pregunta de opcion multiple. Ya no tiene resumen:
 * Tab lleva a `Submit`, y el `1` que se mandaba desmarcaba la primera opcion y
 * dejaba el menu abierto. Con Enter se envia en los dos menus (en el de antes,
 * medido con la 2.1.335). La respuesta libre en una de opcion multiple ahi si
 * tiene secuencia, `4` + texto + Enter + Enter, pero en el de antes el texto se
 * pierde: sigue sin mandarse.
 *
 * De ahi salen las cuatro reglas:
 *
 *  1. **El numero de la opcion es su posicion, 1-based, en el mismo array que
 *     viaja al navegador.** La CLI numera en pantalla siguiendo ese orden.
 *  2. **Una pregunta de opcion unica avanza sola** al elegir; una de opcion
 *     multiple se queda marcando, y hay que sacarla con Tab.
 *  3. Con dos preguntas o mas, al terminar la ultima el menu muestra `1. Submit
 *     answers`, y ese `1` es lo que envia. Con una sola no: la de opcion unica
 *     ya se envio con su numero, y la de opcion multiple se envia con Enter.
 *  4. **La respuesta libre es una opcion mas**, la que sigue a las reales:
 *     `Type something` esta en la posicion `optionCount + 1`. Teclear su numero
 *     abre la edicion en el sitio, el texto se pega, y el Enter la confirma
 *     igual que si se hubiera elegido una opcion.
 *
 * Lo que esto asume, y no puede comprobar: que el menu esta recien abierto y
 * nadie lo movio desde la terminal. Es la razon por la que la tarjeta deja de
 * aceptar clics apenas manda, y por la que esto no reintenta nunca.
 *
 * Devuelve las pulsaciones por separado —no una cadena— porque hay que
 * escribirlas espaciadas: ver `ANSWER_KEY_INTERVAL_MS`. Y devuelve null si lo
 * elegido no describe una respuesta valida —un indice que no existe, una
 * pregunta sin responder, dos opciones en una pregunta de opcion unica—:
 * mandar una secuencia a medias deja el menu a mitad de camino con teclas
 * sueltas escritas en el prompt, que es peor que no mandar nada.
 */
export function buildAnswerKeys(
  questions: readonly { readonly multiSelect: boolean; readonly optionCount: number }[],
  selections: readonly AnswerSelection[],
): string[] | null {
  if (questions.length === 0 || selections.length !== questions.length) return null;

  const keys: string[] = [];
  for (const [index, question] of questions.entries()) {
    const chosen = selections[index];
    if (chosen === undefined) return null;

    if (isFreeText(chosen)) {
      // Regla 4. El texto se sanea como el de cualquier envio: un `ESC[201~`
      // adentro cerraria el pegado y el resto entraria como teclas.
      const clean = sanitizeForPaste(chosen.text).trim();
      if (clean.length === 0 || clean.length > MAX_SUBMIT_CHARS) return null;
      // La opcion libre queda detras de las reales; con nueve o mas, su numero
      // ya no se puede teclear (ver abajo).
      if (question.optionCount >= 9) return null;
      // En una de opcion multiple el numero solo marca la casilla: el texto se
      // perderia y el Enter elegiria otra cosa (medido con la 2.1.309).
      if (question.multiSelect) return null;
      keys.push(String(question.optionCount + 1));
      keys.push(`${PASTE_START}${clean}${PASTE_END}`);
      keys.push(CONFIRM);
      continue;
    }

    if (chosen.length === 0) return null;
    if (!question.multiSelect && chosen.length !== 1) return null;
    if (new Set(chosen).size !== chosen.length) return null;

    for (const option of chosen) {
      if (!Number.isInteger(option) || option < 0 || option >= question.optionCount) {
        return null;
      }
      // Un menu con mas de nueve opciones no se puede responder tecleando el
      // numero: el `10` entraria como `1` y despues `0`. El esquema de la
      // herramienta admite cuatro, asi que no deberia pasar nunca; si pasa,
      // no se manda nada y la pregunta se contesta desde la solapa CLI.
      if (option >= 9) return null;
      keys.push(String(option + 1));
    }
    if (question.multiSelect) keys.push(TAB);
  }

  // Regla 3: el resumen con el `1` es de dos preguntas o mas. Con una sola, la
  // de opcion unica ya se envio (con su numero, o con el Enter del texto libre),
  // y en la de opcion multiple el Tab dejo la marca en lo que envia.
  if (questions.length > 1) keys.push('1');
  else if (questions[0]?.multiSelect === true) keys.push(CONFIRM);

  return keys;
}

/**
 * Las pulsaciones que llevan del modo de permiso actual al que se pidio.
 *
 * `shift+tab` es lo unico que cambia el modo en una sesion viva —la CLI 2.1.260
 * no tiene comando de barra para esto— y **cicla**, asi que hay que saber donde
 * se esta parado. La cuenta la hace `cycleDistance`; aca solo se repite la
 * secuencia esa cantidad de veces.
 *
 * Devuelve null si no hay forma de llegar ciclando (un modo fuera del ciclo) y
 * una lista vacia si ya se esta en el destino, que no es un error: es que no
 * hay nada que escribir.
 *
 * `cycle` es el de la CLI de la pestana (`permissionCycle.modes`). Sin el, el de
 * Claude Code, que es el que se contaba antes de que hubiera otra CLI con modos
 * (hito 27): mismo orden, mismas pulsaciones.
 */
export function buildModeKeys(
  from: string,
  to: string,
  cycle: readonly string[] = PERMISSION_MODE_CYCLE,
): string[] | null {
  const distance = cycleDistance(from, to, cycle);
  if (distance === null) return null;
  return Array.from({ length: distance }, () => SHIFT_TAB);
}

/** Lo que el servidor hace con un pedido de cambio de modo. */
export type ModeChangePlan =
  /** Ya esta en ese modo: no se escribe nada y no es un error. */
  | { kind: 'none' }
  | { kind: 'keys'; keys: string[] }
  | { kind: 'refused'; reason: 'pending-confirmation' | 'unreachable'; text: ServerText };

/**
 * Por que no se cambia el modo con una confirmacion abierta. Los textos para el
 * usuario van como clave: la frase la arma la web en su idioma (§6.23).
 */
export const MODE_PENDING_CONFIRMATION_TEXT: ServerText = serverText('modePendingConfirmation');

/**
 * Por que no se manda un mensaje del cuadro mientras la CLI espera una
 * respuesta, con una CLI cuya confirmacion abierta aprueba lo que llegue
 * (`approvesPendingOnCycle`, hito 27, R27-2): el Enter aparte del mensaje cae
 * sobre la opcion resaltada. Distingue el permiso, igual que la barra.
 */
export function pendingSubmitText(label: string, waitingFor: string): ServerText {
  return waitingFor === 'permission prompt'
    ? serverText('pendingSubmitPermission', { label })
    : serverText('pendingSubmitAnswer', { label });
}

/** `answer-failed`: la pregunta ya se contesto, se cerro, o no es la abierta. */
export const ANSWER_NOT_PENDING_TEXT: ServerText = serverText('answerNotPending');

/** `answer-failed`: lo elegido no tiene la forma de la pregunta. */
export const ANSWER_INVALID_TEXT: ServerText = serverText('answerInvalid');

/** `answer-failed`: una respuesta escrita a una pregunta que no la acepta (hito 29, B4). */
export const ANSWER_NO_FREE_TEXT_TEXT: ServerText = serverText('answerNoFreeText');

/**
 * `answer-failed`: la pregunta leida de la pantalla (§5.5.4) ya no es la misma
 * al releerla, o el menu esta tocado en la solapa CLI. No se escribio nada.
 */
export const ANSWER_MENU_CHANGED_TEXT: ServerText = serverText('answerMenuChanged');

/** `answer-failed`: una respuesta escrita en una pregunta de opcion multiple (ver `buildAnswerKeys`). */
export const ANSWER_FREE_TEXT_MULTI_TEXT: ServerText = serverText('answerFreeTextMulti');

/** Por que `buildAnswerKeys` no armo teclas: la respuesta escrita que no se puede teclear, o lo demas. */
export function answerKeysRefusal(
  questions: readonly { readonly multiSelect: boolean }[],
  selections: readonly AnswerSelection[],
): ServerText {
  const freeInMulti = questions.some((question, index) => {
    const chosen = selections[index];
    return question.multiSelect && chosen !== undefined && isFreeText(chosen);
  });
  return freeInMulti ? ANSWER_FREE_TEXT_MULTI_TEXT : ANSWER_INVALID_TEXT;
}

/**
 * El texto de `answer-failed` para como termino una respuesta por la API de la
 * CLI (`QuestionChannel`, hito 29), o null si se contesto. Los dos primeros son
 * los mismos que con teclas: la tarjeta no distingue por donde se mando.
 */
export function answerFailureText(outcome: QuestionAnswerOutcome): ServerText | null {
  switch (outcome) {
    case 'answered':
      return null;
    case 'not-pending':
      return ANSWER_NOT_PENDING_TEXT;
    case 'invalid':
      return ANSWER_INVALID_TEXT;
    case 'no-free-text':
      return ANSWER_NO_FREE_TEXT_TEXT;
  }
}

/**
 * Por que no se manda un mensaje del cuadro mientras la CLI espera, con una CLI
 * que declara `waitingBlocksSubmit` (hito 29, D12). No distingue la clase de
 * espera: el registro solo sabe que espera, y la barra ya dice cual.
 */
export function waitingSubmitText(label: string): ServerText {
  return serverText('waitingSubmit', { label });
}

/**
 * Decide si un mensaje del cuadro se rechaza antes de encolarlo, sin escribir
 * nada: el socket solo ejecuta lo que sale de aca, y asi se prueba sin pty.
 * null si pasa; si no, el motivo para `submit-failed`.
 *
 * Tres rechazos, en este orden:
 *
 *  1. **La CLI publica que espera algo, y su confirmacion abierta aprueba lo
 *     que llegue** (`approvesPendingOnCycle`, R27-2): el Enter del mensaje
 *     caeria sobre la opcion resaltada. Con Claude Code la capacidad es false.
 *  2. **La CLI declara `waitingBlocksSubmit` y la pestana esta esperando**
 *     (hito 29, D12): con un permiso o una pregunta abiertos, el pegado y su
 *     Enter caerian en el menu. `activity` es la del registro, que la sigue
 *     haya o no alguien mirando la conversacion. Con Claude Code la capacidad
 *     es false.
 *  3. **La pestana no deja ver su estado** (`blind`, `blindToApprovals`) y
 *     tiene una llamada sin resultado de este proceso: puede ser un menu (A1
 *     del hito 25; por pestana desde R27-1).
 */
export function submitRefusal(input: {
  label: string;
  approvesPendingOnCycle: boolean;
  waitingFor: string | null;
  /** Ausente: false. */
  waitingBlocksSubmit?: boolean;
  /** La actividad de la pestana en el registro. Ausente: null. */
  activity?: TerminalActivity | null;
  blind: boolean;
  openToolCall: boolean;
}): ServerText | null {
  if (input.approvesPendingOnCycle && input.waitingFor !== null) {
    return pendingSubmitText(input.label, input.waitingFor);
  }
  if (input.waitingBlocksSubmit === true && input.activity === 'waiting') {
    return waitingSubmitText(input.label);
  }
  if (input.blind && input.openToolCall) return serverText('openToolSubmit', { label: input.label });
  return null;
}

/**
 * Decide un cambio de modo sin escribir nada: el socket solo ejecuta lo que
 * sale de aca, y asi se prueba sin pty.
 *
 * Dos rechazos, en este orden:
 *
 *  1. **Una confirmacion abierta, con una CLI cuyo ciclo la aprueba**
 *     (`approvesPendingOnCycle`, hito 27). La tecla que cicla, con ediciones
 *     esperando permiso, cambia de modo *y las aprueba*: un clic en el combo
 *     aprobaria algo que nadie leyo. `waitingFor` es lo que la CLI publica en
 *     ese momento; sin fuente de estado es null y el pedido pasa: ahi lo frena
 *     la pantalla, que se mira antes de cada tecla (`readMode`). Con Claude Code
 *     la capacidad es false y esto no cambia nada.
 *  2. **Un destino fuera del ciclo**: mandar la tecla sin saber a donde lleva
 *     deja a la pestana en un modo que nadie pidio.
 */
export function planModeChange(input: {
  cycle: PermissionCycleCapability;
  current: PermissionMode;
  target: PermissionMode;
  waitingFor: string | null;
}): ModeChangePlan {
  const { cycle, current, target, waitingFor } = input;
  if (current === target) return { kind: 'none' };
  if (cycle.approvesPendingOnCycle && waitingFor !== null) {
    return { kind: 'refused', reason: 'pending-confirmation', text: MODE_PENDING_CONFIRMATION_TEXT };
  }
  const keys = buildModeKeys(current, target, cycle.modes);
  if (keys === null || keys.length === 0) {
    return { kind: 'refused', reason: 'unreachable', text: serverText('modeUnreachable', { key: cycle.keyLabel }) };
  }
  return { kind: 'keys', keys };
}

/**
 * Los Esc que interrumpen un turno, uno por pulsacion
 * (`AgentInput.interruptPresses`).
 *
 * Por separado y no en una cadena, por lo mismo que las teclas de un menu: una
 * CLI que arma la interrupcion con el primero tiene que ver el segundo como
 * otra pulsacion. Nunca menos de uno: un boton de interrumpir que no escribe
 * nada es peor que uno que escribe de mas.
 */
export function buildInterruptKeys(presses: number): string[] {
  const count = Number.isInteger(presses) && presses > 1 ? presses : 1;
  return Array.from({ length: count }, () => INTERRUPT);
}

/**
 * Arma lo que se le escribe a la pty para un envio del cuadro de escritura.
 *
 * El orden es el que se ve en pantalla: primero los adjuntos, en el orden en
 * que se pegaron, y despues lo que se escribio. Que coincida con la pantalla
 * es lo unico que hace predecible el resultado.
 *
 * Devuelve `null` si no hay nada que mandar: un Enter en un cuadro vacio no
 * tiene por que llegarle a la CLI.
 */
export function buildSubmission(
  text: string,
  attachments: readonly string[],
  options: { readonly send?: boolean } = {},
): string | null {
  const payload = joinedPayload(text, attachments);
  if (payload === null) return null;

  const send = options.send ?? true;
  return `${pasted(payload, true)}${send ? SUBMIT : ''}`;
}

/** Adjuntos y texto en un solo pegado, recortado. null si no queda nada. */
function joinedPayload(text: string, attachments: readonly string[], separator = ' '): string | null {
  const pieces: string[] = [...attachments];
  const clean = sanitizeForPaste(text).trim();
  if (clean.length > 0) pieces.push(clean);

  const payload = pieces.join(separator).slice(0, MAX_SUBMIT_CHARS);
  return payload.length === 0 ? null : payload;
}

/**
 * El texto de un envio tal como queda pegado, sin marcadores ni Enter: lo que
 * la CLI va a guardar como mensaje. null si no hay nada que mandar, o si hay
 * imagenes y la CLI las recibe cada una en su propio pegado (`bare-path-paste`),
 * donde no hay un solo texto que lo diga todo.
 *
 * Existe para quien tiene que reconocer despues ese mensaje en el historial, o
 * devolverselo al cuadro (hito 43, `queued-submits.ts`).
 */
export function submissionPayload(
  text: string,
  imagePaths: readonly string[],
  style: ImageReferenceStyle | null,
): string | null {
  if (imagePaths.length > 0 && (style === null || style === 'bare-path-paste')) return null;
  const effective = style ?? 'at-quoted';
  return joinedPayload(
    text,
    imagePaths.map((imagePath) => fileReference(imagePath, effective)),
    IMAGE_REFERENCE_SEPARATORS[effective] ?? ' ',
  );
}

/** Un texto ya saneado, con o sin los marcadores de pegado. */
function pasted(payload: string, markers: boolean): string {
  return markers ? `${PASTE_START}${payload}${PASTE_END}` : payload;
}

/** Lo que la CLI recibe como texto de una pieza: sin los marcadores del pegado. */
export function pieceText(piece: string): string {
  return piece.replaceAll(PASTE_START, '').replaceAll(PASTE_END, '');
}

/** Lo que `buildSubmissionWrites` necesita saber de la CLI (`AgentInput`). */
export interface SubmissionShape {
  readonly imageReference: ImageReferenceStyle | null;
  readonly pasteMarkers: boolean;
  /**
   * El Enter como pieza propia aunque no haya imagenes que separar. Ausente es
   * false. Con `bare-path-paste` el Enter ya va aparte y esto no cambia nada.
   */
  readonly enterSeparately?: boolean;
  /** La tecla Fin delante del Enter (`AgentInput.endBeforeSubmit`). Ausente es false. */
  readonly endBeforeSubmit?: boolean;
  /** La cita de una respuesta, en su propio pegado (`AgentInput.quoteApart`). Ausente es false. */
  readonly quoteApart?: boolean;
}

/**
 * Lo escrito y la cita de una respuesta, cada uno con su pegado (hito 67,
 * §4.4.2), o null si no hay cita o no hay nada delante de ella.
 *
 * Los dos saltos con los que empieza el segundo pegado no son adorno: separan
 * la cita si la CLI no la envuelve, y con el de la marca suman los tres que
 * hacen que la envuelva siempre.
 */
function replyPastes(
  text: string,
  imagePaths: readonly string[],
  style: ImageReferenceStyle | null,
): { reply: string; quote: string } | null {
  const clean = sanitizeForPaste(text);
  const at = replyQuoteStart(clean);
  if (at === null) return null;
  const reply = submissionPayload(clean.slice(0, at), imagePaths, style);
  return reply === null ? null : { reply, quote: `\n\n${clean.slice(at).trim()}` };
}

/**
 * Las piezas de un envio del cuadro de escritura, cada una para un write propio.
 *
 * Quien escribe las separa con el `pieceGapMs` de la CLI. La forma depende de
 * como nombra las imagenes:
 *
 *  - `at-quoted` (y sin imagenes, cualquier CLI sin estilo): **una sola pieza**,
 *    la de `buildSubmission` —adjuntos y texto en un pegado, con el Enter
 *    pegado al final—. Con marcadores es, byte por byte, lo que se escribia
 *    antes de que hubiera piezas.
 *  - `quoted-path-line`: tambien un solo pegado, con una linea por imagen
 *    delante del texto (hito 43). La CLI no adjunta nada: el modelo las abre.
 *  - `bare-path-paste`: un pegado por imagen con la ruta sola, despues el del
 *    texto, y el Enter como pieza aparte. Sueltas y no concatenadas: si la CLI
 *    recibe lo pegado como rafaga de teclas, dos pegados seguidos en el tiempo
 *    se funden en uno, "ruta1ruta2texto", que ya no es la ruta de nada.
 *  - Sin `bare-path-paste` pero con `enterSeparately`: la misma pieza unica sin
 *    el Enter, y el Enter aparte. Es para la CLI que puede recibir lo pegado
 *    como rafaga y decidir por el tiempo si un Enter es parte de ella.
 *  - Con `quoteApart` y una respuesta que cita un mensaje del agente: la misma
 *    pieza unica, con dos pegados adentro, lo escrito y la cita (hito 67).
 *
 * Con `endBeforeSubmit`, el Enter lleva la tecla Fin delante, en la misma
 * pieza: Fin tiene que llegar despues de todo lo pegado y justo antes del Enter.
 *
 * Devuelve null si no hay nada que mandar, y tambien si hay imagenes y la CLI
 * no tiene forma de nombrarlas: el socket lo rechaza antes, y esto no escribe
 * a medias un mensaje sin sus imagenes.
 */
export function buildSubmissionWrites(
  text: string,
  imagePaths: readonly string[],
  shape: SubmissionShape,
  options: { readonly send?: boolean } = {},
): string[] | null {
  const send = options.send ?? true;
  const style = shape.imageReference;
  if (imagePaths.length > 0 && style === null) return null;
  const submit = shape.endBeforeSubmit === true ? `${END_KEY}${SUBMIT}` : SUBMIT;

  if (style !== 'bare-path-paste') {
    const apart = shape.quoteApart === true ? replyPastes(text, imagePaths, style) : null;
    const payload = submissionPayload(text, imagePaths, style);
    if (payload === null) return null;
    const message =
      apart === null
        ? pasted(payload, shape.pasteMarkers)
        : `${pasted(apart.reply, shape.pasteMarkers)}${pasted(apart.quote, shape.pasteMarkers)}`;
    if (shape.enterSeparately === true) return send ? [message, submit] : [message];
    return [`${message}${send ? submit : ''}`];
  }

  const pieces: string[] = [];
  for (const imagePath of imagePaths) {
    const clean = sanitizeForPaste(fileReference(imagePath, style)).trim();
    if (clean.length > 0) pieces.push(pasted(clean, shape.pasteMarkers));
  }
  const clean = sanitizeForPaste(text).trim().slice(0, MAX_SUBMIT_CHARS);
  if (clean.length > 0) pieces.push(pasted(clean, shape.pasteMarkers));

  if (pieces.length === 0) return null;
  if (send) pieces.push(submit);
  return pieces;
}

/**
 * Cuanto esperar antes de la primera pieza de un envio (hito 35).
 *
 * `readyAfterLaunchMs` es lo que la CLI declara (`AgentInput`): lo que llega
 * antes de que dibuje su pantalla se pierde. Sin proceso (`launchedAt` null) no
 * se espera: la terminal rechaza la escritura y eso ya se avisa. Nunca mas que
 * el plazo, aunque el reloj haya ido para atras.
 */
export function submitStartDelayMs(launchedAt: number | null, now: number, readyAfterLaunchMs: number): number {
  if (launchedAt === null || readyAfterLaunchMs <= 0) return 0;
  return Math.min(readyAfterLaunchMs, Math.max(0, launchedAt + readyAfterLaunchMs - now));
}

/**
 * Si la pantalla de la CLI muestra el dialogo de arranque que declara su
 * adaptador (`AgentInput.startupDialog`, 20-10-2026). Las lineas se juntan con
 * los espacios normalizados: en una pty angosta la TUI parte la pregunta, y
 * una linea sola no la tendria entera.
 */
export function screenShowsDialog(lines: readonly string[], dialog: RegExp): boolean {
  return dialog.test(lines.join(' ').replace(/\s+/g, ' '));
}
