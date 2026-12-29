/**
 * Las CLIs que la app sabe manejar y lo que cada una permite.
 *
 * La interfaz no pregunta "¿es tal CLI?": pregunta "¿esta CLI tiene ciclo de
 * modos?", "¿acepta imagenes por ruta?". Cada respuesta es una capacidad
 * declarada por el adaptador del servidor y medida contra la CLI de verdad
 * (docs/plan-multi-cli.md §5), y viaja al cliente en `hello`.
 *
 * Todo lo que llega por la red pasa por los parsers de abajo, con la misma
 * regla que el resto de `shared/`: un campo que este lado no entiende no rompe
 * nada, cae al valor que no promete nada.
 */

import type { ModelOption } from './agent-controls.js';
import type { TerminalActivity } from './models.js';
import { isPermissionMode, type PermissionMode } from './permission-modes.js';
import {
  asArrayOf,
  asBoolean,
  asFiniteNumber,
  asLiteral,
  asNonEmptyString,
  asRecord,
  asShortText,
  asString,
} from './validation.js';
import { parseServerText, type ServerText } from './server-text.js';

/**
 * Ids de las CLIs que tienen adaptador en el servidor.
 *
 * Son el nombre de cada CLI como **dato** de compatibilidad, en un solo lugar
 * (regla 2.3): ninguna funcion ni pantalla del producto lleva ese nombre. Cada
 * hito que agrega un adaptador agrega su id aca.
 *
 * No es la misma lista que `MEMORY_AGENT_IDS` (`memory.ts`), y no por descuido:
 * la memoria compartida nombra CLIs que todavia no tienen adaptador —les
 * escribe el archivo de instrucciones, no las lanza—. Lo que si tiene que
 * valer siempre es que esta lista este contenida en aquella: una CLI que la
 * app lanza tiene que poder usar la memoria. Lo comprueba
 * `check-agent-registry.mjs`.
 *
 * Que un id este aca no quiere decir que el servidor lo lance: lo que viaja en
 * `hello` son los adaptadores **registrados**, y un id sin adaptador se trata
 * igual que una CLI no instalada. El orden es el de preferencia: con varias
 * instaladas, la que se abre por defecto sigue siendo la primera.
 */
export const AGENT_IDS = ['claude-code', 'codex', 'opencode', 'antigravity', 'pi'] as const;
export type AgentId = (typeof AGENT_IDS)[number];

/** Tope conservador para argumentos largos en los shims de Windows de Codex. */
export const CODEX_QUEUE_MAX_TEXT_LENGTH = 6_000;

/**
 * Hito 28. De donde vienen las sesiones que existen **solo** en la copia
 * propia: historial huerfano de una herramienta sin adaptador, importado una
 * vez por un script.
 *
 * No son `AgentId`, y no por prolijidad: `AGENT_IDS` es "las CLIs con
 * adaptador", las que se lanzan, se ofrecen en el menu de pestana nueva y
 * reanudan una sesion. Un id de aca no hace nada de eso. Meterlo bajo uno
 * existente haria que "reanudar" buscara una sesion que esa CLI no tiene.
 *
 * Viven en este archivo y no en `vault.ts` porque `models.ts` los necesita en
 * tiempo de ejecucion para parsear `SessionSummary`, y `vault.ts` importa de
 * `models.ts`: al reves seria un ciclo de modulos.
 */
export const IMPORTED_AGENT_IDS = ['gemini-cli', 'antigravity-ide'] as const;
export type ImportedAgentId = (typeof IMPORTED_AGENT_IDS)[number];

/** De quien es una sesion de la barra. Un id importado no se lanza ni se reanuda. */
export type SessionAgentId = AgentId | ImportedAgentId;
export const SESSION_AGENT_IDS: readonly SessionAgentId[] = [...AGENT_IDS, ...IMPORTED_AGENT_IDS];

/**
 * Nombres para mostrar de las fuentes importadas. Son dato de compatibilidad
 * (regla 2.3), como las etiquetas que anuncia cada adaptador: ninguna funcion
 * ni pantalla del producto se llama asi.
 */
export const IMPORTED_AGENT_LABELS: Readonly<Record<ImportedAgentId, string>> = {
  'gemini-cli': 'Gemini CLI',
  'antigravity-ide': 'Antigravity IDE',
};

/** true si el id es de una CLI con adaptador: se puede lanzar y reanudar. */
export function isAgentId(value: string): value is AgentId {
  return (AGENT_IDS as readonly string[]).includes(value);
}

/** true si el id es de una fuente que solo existe en la copia propia. */
export function isImportedAgentId(value: string): value is ImportedAgentId {
  return (IMPORTED_AGENT_IDS as readonly string[]).includes(value);
}

/**
 * Como nombra la CLI una imagen adjunta por ruta.
 *
 *  - `at-quoted`: `@"ruta"` dentro del mismo pegado que el texto.
 *  - `bare-path-paste`: cada imagen en su propio pegado, con la ruta sola y
 *    antes del texto. Es para una CLI que adjunta solo si el pegado **entero**
 *    es la ruta de una imagen, y en la que `@` abre un buscador de archivos.
 *  - `quoted-path-line`: una linea por imagen, `Attached image: "ruta"`, antes
 *    del texto y en su mismo pegado. Es para una CLI que no adjunta lo pegado:
 *    el modelo abre la imagen con su herramienta de lectura (§16.5).
 */
export type ImageReferenceStyle = 'at-quoted' | 'bare-path-paste' | 'quoted-path-line';
export const IMAGE_REFERENCE_STYLES: readonly ImageReferenceStyle[] = [
  'at-quoted',
  'bare-path-paste',
  'quoted-path-line',
];

/** Como se menciona un archivo tecleandolo en la terminal. `at`: `@ruta `. */
export type FileMentionStyle = 'at';
export const FILE_MENTION_STYLES: readonly FileMentionStyle[] = ['at'];

/**
 * De donde sale la ventana de contexto.
 *
 *  - `usage-with-variants`: tokens por respuesta mas la variante resuelta
 *    (CLAUDE.md 4.5.1).
 *  - `token-count`: la CLI escribe la ventana exacta junto a los tokens, y la
 *    anuncia al empezar cada turno. No hay nada que reconstruir.
 *  - `usage-with-catalog`: tokens por respuesta mas el limite que da el
 *    catalogo de modelos de la propia CLI, por proveedor y modelo.
 *  - `status-line`: la CLI no escribe tokens en su historial y los publica
 *    solo por su status line, con la ventana exacta. Hace falta que el usuario
 *    la haya configurado; sin ella la CLI no declara ninguna fuente.
 */
export type ContextWindowSource =
  | 'usage-with-variants'
  | 'token-count'
  | 'usage-with-catalog'
  | 'status-line';
export const CONTEXT_WINDOW_SOURCES: readonly ContextWindowSource[] = [
  'usage-with-variants',
  'token-count',
  'usage-with-catalog',
  'status-line',
];

/** Avisos de entorno que un adaptador puede levantar al arrancar. */
export type EnvironmentNoticeId = 'child-session-marker';
export const ENVIRONMENT_NOTICE_IDS: readonly EnvironmentNoticeId[] = ['child-session-marker'];

export interface PermissionCycleCapability {
  /** El ciclo, en el orden en que lo recorre la tecla. */
  modes: readonly PermissionMode[];
  /** Con que modo lanza la app cada pestana. Punto de partida de la cuenta. */
  launchMode: PermissionMode;
  /** Nombre de la tecla que cicla, para los textos ("shift+tab"). */
  keyLabel: string;
  /**
   * true si ciclar con una confirmacion pendiente **la aprueba**.
   *
   * Pasa con una CLI cuya documentacion dice que la tecla, con ediciones
   * esperando permiso, cambia de modo y las aprueba de paso. Ahi un clic en el
   * combo aprobaria algo que nadie leyo, y el cambio se rechaza mientras haya
   * una confirmacion abierta. Ausente al parsear es false: no invalida el ciclo.
   */
  approvesPendingOnCycle: boolean;
  /**
   * true si el combo ofrece `bypassPermissions` ("Sin preguntas", bandera de
   * arranque `--dangerously-skip-permissions`): cambiar a/desde el relanza la
   * CLI en la misma conversacion. Ausente al parsear es false.
   */
  bypassOption?: boolean;
}

/**
 * Si la status line opcional de una CLI esta configurada, segun su
 * `settings.json`.
 *
 *  - `active`: apunta al script de la app y no esta desactivada.
 *  - `missing`: no hay archivo, no hay `statusLine` o no es un comando.
 *  - `other-command`: hay una status line, pero es otra.
 *  - `disabled`: es la de la app con `enabled: false`.
 *  - `unreadable`: el archivo existe y no es un objeto JSON.
 */
export type StatusLineState = 'active' | 'missing' | 'other-command' | 'disabled' | 'unreadable';
export const STATUS_LINE_STATES: readonly StatusLineState[] = [
  'active',
  'missing',
  'other-command',
  'disabled',
  'unreadable',
];

/**
 * Lo que muestra el dialogo de configuracion de la status line.
 *
 * Las dos rutas son **para mostrar**: viajan del servidor al navegador local,
 * como el `cwd` de un proyecto, y el cliente nunca las devuelve (CLAUDE.md 2.4).
 * La app no escribe el `settings.json` de la CLI: el usuario pega el fragmento.
 */
export interface StatusLineSetupInfo {
  state: StatusLineState;
  settingsPath: string;
  scriptPath: string;
  /**
   * El JSON que el usuario fusiona con su `settings.json`, o null si no hay uno
   * que funcione: en Windows la CLI corre la linea con `cmd /c` y ninguna
   * comilla llega viva al programa, asi que una carpeta con caracteres que
   * `cmd` interpreta no tiene fragmento posible. El dialogo dice por que.
   */
  fragment: string | null;
  /**
   * true si la CLI no deja que su propio agente edite `settingsPath`: pedirselo
   * gasta un mensaje y termina en "no puedo" (Antigravity, §12.21). Ausente, se
   * le puede pedir.
   */
  ownAgentBlocked?: true;
}

/**
 * Como se protege la carpeta una CLI lanzada para revisar (hito 49, §6.38).
 *
 *  - `cli`: la propia CLI se niega a editar: su modo plan o su sandbox de solo
 *    lectura.
 *  - `tools`: se la lanza sin sus herramientas de editar y escribir, pero su
 *    consola todavia puede escribir. Solo lectura a medias: lo dice el dialogo.
 */
export type ReadOnlyGuard = 'cli' | 'tools';
export const READ_ONLY_GUARDS: readonly ReadOnlyGuard[] = ['cli', 'tools'];

/**
 * El arranque sin editar de una CLI, medido contra ella (hito 49). Sin esto,
 * la interfaz no ofrece la CLI "en solo lectura" y el servidor no la lanza asi.
 */
export interface ReadOnlyLaunchCapability {
  /**
   * El modo de permiso en el que arranca, si la CLI tiene ciclo de modos: es el
   * punto de partida del combo en esa pestana (`launchModeFor`). null si no
   * tiene ciclo.
   */
  mode: PermissionMode | null;
  guard: ReadOnlyGuard;
}

/** Un nivel de esfuerzo ofrecido: lo que se le pasa al comando y como se lee. */
export interface EffortOption {
  value: string;
  label: string;
}

export type NativeVoiceMode = 'dictation' | 'live';

/** Control nativo medido en una CLI concreta. El cliente nunca recibe comandos arbitrarios. */
export type NativeVoiceControl =
  | 'claude-hold-space'
  | 'antigravity-dictation'
  | 'antigravity-live'
  | 'codex-live-f8';

export interface NativeVoiceModeOption {
  mode: NativeVoiceMode;
  control: NativeVoiceControl;
}

export interface NativeVoiceCapability {
  defaultMode: NativeVoiceMode;
  modes: readonly NativeVoiceModeOption[];
}

/**
 * Lo que la interfaz dibuja o esconde, por CLI.
 *
 * Cada campo es una decision medida, no una promesa. Viaja al cliente en
 * `hello`.
 */
export interface AgentCapabilities {
  /** La app fija el id de sesion al lanzar. false = hay que descubrirlo. */
  sessionIdAtLaunch: boolean;
  /** Se puede reanudar una sesion por id. */
  resume: boolean;
  /** La CLI publica ocupada/libre/esperando por proceso. */
  statusSource: boolean;
  /** Se puede esperar "lista para recibir" antes de pegar (mandar una nota). */
  readySignal: boolean;
  permissionCycle: PermissionCycleCapability | null;
  /** Codex exposes profiles and approval settings through `/permissions` arguments. */
  codexPermissions: boolean;
  /**
   * Modelos que acepta el comando de modelo con argumento, o null si la CLI no
   * lo tiene.
   *
   * Es la lista y no un "si/no" porque otra CLI acepta el mismo comando con
   * otros nombres: con un booleano, el combo quedaria atado a los de esta.
   */
  models: readonly ModelOption[] | null;
  /** Niveles que acepta el comando de esfuerzo con argumento, o null. */
  efforts: readonly EffortOption[] | null;
  /**
   * Hito 60 (§4.8.2). Los niveles de esfuerzo que la CLI acepta al arrancar:
   * con Claude Code, `--effort <nivel>`, medido con la 2.1.332. Ausente, la app
   * no elige el esfuerzo al lanzar, Ajustes no lo ofrece y la CLI arranca con el
   * de su configuracion, como siempre.
   */
  launchEfforts?: readonly string[];
  /**
   * Hito 61 (§4.8.3). Los modelos que la CLI acepta al arrancar, por su alias:
   * con Claude Code, `--model <alias>`, medido con la 2.1.335. Ausente, la app
   * no elige el modelo al lanzar, Ajustes no lo ofrece y la CLI arranca con el
   * de su configuracion, como siempre.
   */
  launchModels?: readonly string[];
  /**
   * Hito 68. Los modos de permiso que la CLI acepta al arrancar (incluyendo
   * `bypassPermissions` si soporta `--dangerously-skip-permissions`). Ausente,
   * Ajustes no ofrece "Modo al abrir" para esta CLI.
   */
  launchModes?: readonly PermissionMode[];
  /**
   * Hito 63 (§6.6.1). La app sabe mandarle el primer mensaje a una conversacion
   * nueva aunque la CLI no avise que esta lista (`readySignal`): mira su
   * pantalla (`ScheduledSendSupport.readyScreen`) y lo da por llegado cuando la
   * pestana recibe su conversacion. Es lo que prende ✈ en una nota con Codex y
   * con Antigravity. Ausente: la nota sale solo con `readySignal`, como siempre.
   */
  firstMessageSend?: boolean;
  /** Las preguntas de eleccion se contestan desde la tarjeta. */
  questionCards: boolean;
  /** Dictado o voz en vivo que la CLI ya implementa. Ausente: no se ofrece. */
  nativeVoice?: NativeVoiceCapability;
  imagesByPath: ImageReferenceStyle | null;
  /** "Insertar como @ruta" del arbol de archivos. */
  fileMentions: FileMentionStyle | null;
  /** "Volver aqui" manda Esc Esc. */
  rewind: boolean;
  /**
   * Hito 64 (§10.26). Volver atras deshace solo la conversacion: los archivos
   * que el agente cambio quedan como estan (Codex). El dialogo ofrece una sola
   * opcion y lo dice. Ausente: la CLI ofrece deshacer tambien el codigo, como
   * siempre.
   */
  rewindKeepsFiles?: boolean;
  /**
   * Hito 64 (§10.26). "Editar" en la burbuja "enviado" detiene al agente y
   * vuelve atras con el menu de rewind (`agent.editSent`): la CLI no devuelve
   * el mensaje a su caja al detenerla. Solo con `rewind`. Ausente: "Editar" sale
   * solo con la CLI que devuelve el mensaje al detenerla, como siempre.
   */
  editSentByRewind?: boolean;
  contextWindowSource: ContextWindowSource | null;
  /** Solapa Planes. */
  plans: boolean;
  /**
   * Mientras la CLI espera un permiso o una respuesta, el cuadro no manda y el
   * servidor rechaza el envio (hito 29, D12).
   *
   * Existe por la CLI cuyo menu de espera recibiria el pegado y su Enter como
   * teclas, y que ademas publica su estado: ahi el candado de una herramienta
   * sin resultado (CLAUDE.md 10.8) se apaga con `statusSource`, y sin esto no
   * quedaria ninguno. Hoy ninguna CLI lo declara.
   */
  waitingBlocksSubmit: boolean;
  /**
   * "Forzar envio ahora" en los mensajes en cola (hito 45, §6.35): la app sabe
   * hacer que el agente lea ya lo que espera, con la tecla de "enviar ya" de la
   * CLI o deteniendo y volviendo a mandar. Medido por CLI; la forma la decide el
   * servidor (`AgentAdapter.promptQueue`).
   */
  forceSend: boolean;
  /**
   * Editar lo que espera en la cola (§6.35.1): la app sabe sacarlo de la cola
   * de la CLI y traerlo al cuadro, con la tecla de la CLI (la flecha arriba, o
   * la de Pi) y comprobando en su pantalla que salio y que su caja quedo vacia.
   * Medido por CLI; como, lo decide el servidor (`AgentAdapter.queueEdit`).
   */
  editQueue: boolean;
  /**
   * Hito 51 (§6.39). La app sabe mandarle sola un mensaje programado: sabe si
   * la CLI esta libre, si otro proceso tiene la conversacion abierta, y cuando
   * quedo lista despues de abrirla. Medido por CLI; sin esto, el reloj del
   * cuadro no aparece y el servidor rechaza programar.
   */
  scheduledSend: boolean;
  /** La CLI ofrece una orden estable para encolar texto en una sesion viva. */
  codexNativeQueue: boolean;
  /**
   * Hito 54 (§6.38). "Pasar a una rama aparte": la misma conversacion sigue en
   * la carpeta de una rama nueva. Medido por CLI: que se retome desde otra
   * carpeta del repo con todo su contexto, y donde sigue escribiendo su archivo.
   * Sin esto, el boton no aparece y el servidor rechaza mudar la pestana.
   */
  moveToWorktree: boolean;
  /**
   * Hito 49. Como arranca la CLI que revisa una rama aparte sin tocarla, o null
   * si no tiene un modo medido para eso: ahi la pestana de revision arranca
   * como cualquier otra, y el dialogo lo dice antes de pedir nada.
   */
  readOnlyLaunch: ReadOnlyLaunchCapability | null;
}

/**
 * true si la app no puede ver un menu de aprobacion abierto en esta pestana.
 *
 * Se decide por pestana y no por configuracion (R27-1 del hito 27): una CLI
 * que publica su estado solo si el usuario configuro algo puede tenerlo
 * configurado y no publicar nada —el script falla, `node` no esta en el PATH,
 * la CLI lo apago tras varios fallos—, y esa pestana sigue `unknown`. Ahi vale
 * lo mismo que sin fuente: una llamada sin resultado puede ser un menu. Con
 * Claude Code una pestana nunca esta `unknown`, asi que no cambia nada.
 *
 * `activity` es la de la pestana; null o ausente, no se sabe cual (sin
 * suscripcion): cuenta solo la capacidad.
 */
export function blindToApprovals(
  capabilities: Pick<AgentCapabilities, 'statusSource'>,
  activity: TerminalActivity | null = null,
): boolean {
  return !capabilities.statusSource || activity === 'unknown';
}

/** Nada declarado. Es el valor de cada campo ausente o invalido al parsear. */
export const NO_CAPABILITIES: AgentCapabilities = {
  sessionIdAtLaunch: false,
  resume: false,
  statusSource: false,
  readySignal: false,
  permissionCycle: null,
  codexPermissions: false,
  models: null,
  efforts: null,
  questionCards: false,
  imagesByPath: null,
  fileMentions: null,
  rewind: false,
  contextWindowSource: null,
  plans: false,
  waitingBlocksSubmit: false,
  forceSend: false,
  editQueue: false,
  scheduledSend: false,
  codexNativeQueue: false,
  moveToWorktree: false,
  readOnlyLaunch: null,
};

/**
 * El modo con el que arranca una pestana, que es desde donde se cuentan las
 * pulsaciones del ciclo mientras la CLI no diga otro. Una pestana de revision
 * (hito 49) arranca en el modo de solo lectura de su CLI, si lo tiene; las
 * demas, en el de siempre. null si la CLI no tiene ciclo.
 */
export function launchModeFor(
  capabilities: Pick<AgentCapabilities, 'permissionCycle' | 'readOnlyLaunch'>,
  review: boolean,
): PermissionMode | null {
  const cycle = capabilities.permissionCycle;
  if (cycle === null) return null;
  const readOnly = review ? (capabilities.readOnlyLaunch?.mode ?? null) : null;
  return readOnly !== null && cycle.modes.includes(readOnly) ? readOnly : cycle.launchMode;
}

/**
 * La forma de un nivel de esfuerzo que puede llegar a la linea de comandos:
 * solo minusculas, hasta 16. Con un shim `.cmd` la linea pasa por `cmd /c`
 * (§3.1), y un `max&calc` escrito a mano en `settings.json` se ejecutaria.
 */
export function isEffortLevel(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z]{1,16}$/.test(value);
}

/**
 * Con que esfuerzo se lanza una CLI (hito 60, §4.8.2), o null para lanzarla
 * como siempre. Solo un nivel que la CLI declara **ahora** en
 * `launchEfforts`: lo guardado pudo quedar de otra version de la CLI, o
 * escribirlo cualquiera en `settings.json`.
 */
export function launchEffortFor(
  capabilities: Pick<AgentCapabilities, 'launchEfforts'>,
  stored: string | null | undefined,
): string | null {
  if (!isEffortLevel(stored)) return null;
  return capabilities.launchEfforts?.includes(stored) === true ? stored : null;
}

/**
 * La forma de un alias de modelo que puede llegar a la linea de comandos
 * (hito 61, §4.8.3): minusculas, digitos, `.` y `-`, sin empezar por `-`, con
 * un `[1m]` final opcional, hasta 32 caracteres. Por lo mismo que el esfuerzo:
 * con un shim `.cmd` la linea pasa por `cmd /c` (§3.1), y un `opus&calc`
 * escrito a mano en `settings.json` se ejecutaria.
 */
export function isModelAlias(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 32 && /^[a-z0-9][a-z0-9.-]*(?:\[1m\])?$/.test(value);
}

/**
 * Con que modelo se lanza una CLI (hito 61, §4.8.3), o null para lanzarla como
 * siempre. Solo un alias que la CLI declara **ahora** en `launchModels`, como
 * el esfuerzo. Quien llama decide cuando: el registro lo pide solo para una
 * conversacion que empieza, porque una que se reanuda sigue con su modelo.
 */
export function launchModelFor(
  capabilities: Pick<AgentCapabilities, 'launchModels'>,
  stored: string | null | undefined,
): string | null {
  if (!isModelAlias(stored)) return null;
  return capabilities.launchModels?.includes(stored) === true ? stored : null;
}

/**
 * Con que modo de permiso se lanza una CLI (hito 68), o null para lanzarla con
 * el modo por defecto del adaptador. Solo un modo que la CLI declara en
 * `launchModes`.
 */
export function preferredLaunchModeFor(
  capabilities: Pick<AgentCapabilities, 'launchModes'>,
  stored: PermissionMode | null | undefined,
): PermissionMode | null {
  if (!isPermissionMode(stored)) return null;
  return capabilities.launchModes?.includes(stored) === true ? stored : null;
}

/** Una CLI tal como la ve el cliente. */
export interface AgentInfo {
  id: AgentId;
  /** Lo que ve el usuario cuando hay mas de una CLI para elegir. */
  label: string;
  /** Nombre en el PATH. */
  command: string;
  available: boolean;
  /** Primera linea de `--version`, o null. */
  version: string | null;
  installUrl: string;
  /** Que decir cuando `available` es false, como clave (§6.23); null si esta. */
  missingMessage: ServerText | null;
  capabilities: AgentCapabilities;
  environmentNotice: EnvironmentNoticeId | null;
  /** Estado de la status line opcional; null para toda CLI que no la tenga. */
  statusLine: StatusLineSetupInfo | null;
  /**
   * Hito 47. La status line que publica los limites del plan de la cuenta, en la
   * CLI que solo los publica por ahi y no la necesita para nada mas; null en las
   * demas. Va aparte de `statusLine` porque no cambia ninguna capacidad: sin
   * ella la pestana sigue igual y solo falta el medidor del plan (§6.37).
   */
  planLimitsSetup: StatusLineSetupInfo | null;
}

/** true si hay que ofrecer elegir CLI: mas de una disponible. */
export function shouldOfferAgentChoice(agents: readonly AgentInfo[]): boolean {
  return agents.filter((agent) => agent.available).length > 1;
}

// ---------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------

/**
 * El ciclo de modos, o null.
 *
 * Todo o nada: un ciclo con un modo que este cliente no conoce no se puede
 * recorrer contando pulsaciones, y un punto de partida que no esta en el ciclo
 * tampoco.
 */
export function parsePermissionCycle(value: unknown): PermissionCycleCapability | null {
  const record = asRecord(value);
  if (record === null) return null;

  const rawModes = record['modes'];
  if (!Array.isArray(rawModes) || rawModes.length === 0) return null;
  const modes: PermissionMode[] = [];
  for (const mode of rawModes) {
    if (!isPermissionMode(mode)) return null;
    modes.push(mode);
  }

  const launchMode = record['launchMode'];
  if (!isPermissionMode(launchMode) || !modes.includes(launchMode)) return null;

  const keyLabel = asNonEmptyString(record['keyLabel']);
  if (keyLabel === null) return null;

  return {
    modes,
    launchMode,
    keyLabel,
    approvesPendingOnCycle: record['approvesPendingOnCycle'] === true,
    ...(record['bypassOption'] === true ? { bypassOption: true } : {}),
  };
}

/**
 * El arranque en solo lectura, o null. Todo o nada: una proteccion que este
 * cliente no conoce no se puede describir, y no se ofrece como solo lectura.
 */
export function parseReadOnlyLaunch(value: unknown): ReadOnlyLaunchCapability | null {
  const record = asRecord(value);
  if (record === null) return null;
  const guard = asLiteral(record['guard'], READ_ONLY_GUARDS);
  const rawMode = record['mode'];
  if (guard === null || (rawMode !== null && !isPermissionMode(rawMode))) return null;
  return { mode: rawMode === null ? null : rawMode, guard };
}

/**
 * La status line de una CLI, o null.
 *
 * Todo o nada, como el ciclo: un dialogo con un estado que no se entiende o sin
 * la ruta que tiene que mostrar no puede decirle al usuario que hacer. Null
 * esconde el dialogo; no rompe la CLI.
 */
export function parseStatusLineSetupInfo(value: unknown): StatusLineSetupInfo | null {
  const record = asRecord(value);
  if (record === null) return null;

  const state = asLiteral(record['state'], STATUS_LINE_STATES);
  const settingsPath = asNonEmptyString(record['settingsPath']);
  const scriptPath = asNonEmptyString(record['scriptPath']);
  const rawFragment = record['fragment'];
  const fragment = rawFragment === null ? null : asNonEmptyString(rawFragment);
  if (
    state === null ||
    settingsPath === null ||
    scriptPath === null ||
    (rawFragment !== null && fragment === null)
  ) {
    return null;
  }
  return {
    state,
    settingsPath,
    scriptPath,
    fragment,
    ...(record['ownAgentBlocked'] === true ? { ownAgentBlocked: true as const } : {}),
  };
}

/** El nombre del modelo en cada nivel de esfuerzo. Todo o nada: con uno que falte, elegir ese nivel mandaria otra cosa. */
function parseValueByEffort(value: unknown): Record<string, string> | null {
  const record = asRecord(value);
  if (record === null) return null;
  const entries = Object.entries(record);
  if (entries.length === 0 || !entries.every(([, name]) => asNonEmptyString(name) !== null)) return null;
  return Object.fromEntries(entries) as Record<string, string>;
}

function parseModelOption(value: unknown): ModelOption | null {
  const record = asRecord(value);
  if (record === null) return null;

  const optionValue = asNonEmptyString(record['value']);
  const label = asString(record['label']);
  const family = asString(record['family']);
  const long = asBoolean(record['long']);
  const rawWindow = record['window'];
  const window = rawWindow === null ? null : asFiniteNumber(rawWindow);
  if (
    optionValue === null ||
    label === null ||
    family === null ||
    long === null ||
    (rawWindow !== null && window === null)
  ) {
    return null;
  }
  const supportedEfforts = asArrayOf(record['supportedEfforts'], asNonEmptyString);
  const valueByEffort = parseValueByEffort(record['valueByEffort']);
  const quotaGroup = asShortText(record['quotaGroup']);
  const defaultEffort = record['defaultEffort'] === null ? null : asNonEmptyString(record['defaultEffort']);
  return {
    value: optionValue,
    label,
    family,
    long,
    window,
    ...(supportedEfforts === null ? {} : { supportedEfforts }),
    ...(valueByEffort === null ? {} : { valueByEffort }),
    ...(quotaGroup === null ? {} : { quotaGroup }),
    ...(typeof record['isDefault'] === 'boolean' ? { isDefault: record['isDefault'] } : {}),
    ...(defaultEffort !== null || record['defaultEffort'] === null ? { defaultEffort } : {}),
  };
}

function parseEffortOption(value: unknown): EffortOption | null {
  const record = asRecord(value);
  if (record === null) return null;
  const optionValue = asNonEmptyString(record['value']);
  const label = asString(record['label']);
  if (optionValue === null || label === null) return null;
  return { value: optionValue, label };
}

/**
 * Una lista de opciones de comando, o null.
 *
 * Una lista vacia es null: un combo sin opciones no tiene nada que ofrecer, y
 * decir que el comando existe sin ningun valor que mandarle seria prometer un
 * control que no hace nada.
 */
function parseOptions<T>(value: unknown, parseItem: (item: unknown) => T | null): T[] | null {
  const options = asArrayOf(value, parseItem);
  return options === null || options.length === 0 ? null : options;
}

/**
 * Nunca devuelve null. Cada campo se lee por separado y lo que falta o no se
 * entiende cae al valor de `NO_CAPABILITIES`: un campo nuevo de un servidor mas
 * nuevo esconde un control, no rompe la pantalla.
 */
function parseNativeVoiceCapability(value: unknown): NativeVoiceCapability | null {
  const record = asRecord(value);
  if (record === null || !Array.isArray(record['modes']) || record['modes'].length === 0 || record['modes'].length > 2) return null;
  const parsedModes: NativeVoiceModeOption[] = [];
  for (const value of record['modes']) {
    const mode = asRecord(value);
    if (mode === null || (mode['mode'] !== 'dictation' && mode['mode'] !== 'live')) return null;
    if (mode['control'] !== 'claude-hold-space' && mode['control'] !== 'antigravity-dictation' &&
        mode['control'] !== 'antigravity-live' && mode['control'] !== 'codex-live-f8') return null;
    parsedModes.push({ mode: mode['mode'], control: mode['control'] });
  }

  const signature = parsedModes.map(({ mode, control }) => `${mode}:${control}`).join(',');
  if (record['defaultMode'] === 'dictation' && signature === 'dictation:claude-hold-space') {
    return { defaultMode: 'dictation', modes: [{ mode: 'dictation', control: 'claude-hold-space' }] };
  }
  if (record['defaultMode'] === 'dictation' && signature === 'dictation:antigravity-dictation,live:antigravity-live') {
    return {
      defaultMode: 'dictation',
      modes: [
        { mode: 'dictation', control: 'antigravity-dictation' },
        { mode: 'live', control: 'antigravity-live' },
      ],
    };
  }
  if (record['defaultMode'] === 'live' && signature === 'live:codex-live-f8') {
    return { defaultMode: 'live', modes: [{ mode: 'live', control: 'codex-live-f8' }] };
  }
  return null;
}

export function parseAgentCapabilities(value: unknown): AgentCapabilities {
  const record = asRecord(value);
  if (record === null) return { ...NO_CAPABILITIES };

  const parsed: AgentCapabilities = {
    sessionIdAtLaunch: record['sessionIdAtLaunch'] === true,
    resume: record['resume'] === true,
    statusSource: record['statusSource'] === true,
    readySignal: record['readySignal'] === true,
    permissionCycle: parsePermissionCycle(record['permissionCycle']),
    codexPermissions: record['codexPermissions'] === true,
    models: parseOptions(record['models'], parseModelOption),
    efforts: parseOptions(record['efforts'], parseEffortOption),
    questionCards: record['questionCards'] === true,
    imagesByPath: asLiteral(record['imagesByPath'], IMAGE_REFERENCE_STYLES),
    fileMentions: asLiteral(record['fileMentions'], FILE_MENTION_STYLES),
    rewind: record['rewind'] === true,
    contextWindowSource: asLiteral(record['contextWindowSource'], CONTEXT_WINDOW_SOURCES),
    plans: record['plans'] === true,
    waitingBlocksSubmit: record['waitingBlocksSubmit'] === true,
    forceSend: record['forceSend'] === true,
    editQueue: record['editQueue'] === true,
    // Ausente en un servidor anterior al hito 51: no se programa nada.
    scheduledSend: record['scheduledSend'] === true,
    // Ausente en servidores anteriores: no se ofrece la cola nativa de Codex.
    codexNativeQueue: record['codexNativeQueue'] === true,
    // Ausente en un servidor anterior al hito 54: ninguna conversacion se muda.
    moveToWorktree: record['moveToWorktree'] === true,
    // Ausente en un servidor anterior al hito 49: ninguna CLI se ofrece en solo lectura.
    readOnlyLaunch: parseReadOnlyLaunch(record['readOnlyLaunch']),
  };
  const nativeVoice = parseNativeVoiceCapability(record['nativeVoice']);
  if (nativeVoice !== null) parsed.nativeVoice = nativeVoice;
  // Hito 60. Ausente en un servidor anterior, o con un nivel que no tiene forma de nivel: no se ofrece.
  const launchEfforts = parseOptions(record['launchEfforts'], (item) => (isEffortLevel(item) ? item : null));
  if (launchEfforts !== null) parsed.launchEfforts = [...new Set(launchEfforts)];
  // Hito 61. Igual con los modelos: ausente en un servidor anterior, o con un alias sin forma de alias, no se ofrece.
  const launchModels = parseOptions(record['launchModels'], (item) => (isModelAlias(item) ? item : null));
  if (launchModels !== null) parsed.launchModels = [...new Set(launchModels)];
  // Hito 68. Modos aceptados al arrancar.
  const launchModes = parseOptions(record['launchModes'], (item) => (isPermissionMode(item) ? item : null));
  if (launchModes !== null) parsed.launchModes = [...new Set(launchModes)];
  // Hito 63. Ausente en un servidor anterior: la nota sale solo con `readySignal`, como siempre.
  if (record['firstMessageSend'] === true) parsed.firstMessageSend = true;
  // Hito 64. Ausente en un servidor anterior: el dialogo ofrece deshacer el codigo, como siempre.
  if (record['rewindKeepsFiles'] === true) parsed.rewindKeepsFiles = true;
  if (record['editSentByRewind'] === true) parsed.editSentByRewind = true;
  return parsed;
}

/** Una CLI, o null si su id no es uno que este cliente conozca. */
export function parseAgentInfo(value: unknown): AgentInfo | null {
  const record = asRecord(value);
  if (record === null) return null;

  const id = asLiteral(record['id'], AGENT_IDS);
  const label = asString(record['label']);
  const command = asString(record['command']);
  const installUrl = asString(record['installUrl']);
  if (id === null || label === null || command === null || installUrl === null) return null;

  return {
    id,
    label,
    command,
    available: record['available'] === true,
    version: asString(record['version']),
    installUrl,
    missingMessage: parseServerText(record['missingMessage']),
    capabilities: parseAgentCapabilities(record['capabilities']),
    environmentNotice: asLiteral(record['environmentNotice'], ENVIRONMENT_NOTICE_IDS),
    statusLine: parseStatusLineSetupInfo(record['statusLine']),
    // Ausente en un servidor anterior al hito 47: null, sin medidor del plan que configurar.
    planLimitsSetup: parseStatusLineSetupInfo(record['planLimitsSetup']),
  };
}
