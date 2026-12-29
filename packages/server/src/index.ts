/**
 * Arranque de Agent Workbench.
 *
 * Un solo proceso: sirve la UI y el WebSocket en el mismo puerto. Eso no es
 * casualidad — con un unico origen, el chequeo de Origin y el token funcionan
 * igual en desarrollo y en produccion, sin excepciones que despues se olvidan
 * de sacar.
 */

import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { FILE_PAGE_PASS_PARAM, FILE_PAGE_PATH, TOKEN_QUERY_PARAM, type AgentInfo, type TerminalId } from '@agent-workbench/shared';
import { ArchivedSessions } from './archived-sessions.js';
import type { CliLocation } from './agents/adapter.js';
import { createAgentRegistry, type AgentRegistry } from './agents/registry.js';
import { migrateLegacyConfigDir } from './config-dir-migration.js';
import { ConversationHub } from './conversation-hub.js';
import { interfacePolicy, servePage, type PageGrant } from './html-view.js';
import { openBrowser } from './open-browser.js';
import { ensurePtyHelperExecutable } from './pty-helper.js';
import { RemoteAccessService } from './remote-access-service.js';
import { RemoteDevicesStore } from './remote-devices-store.js';
import {
  LOOPBACK_HOST,
  authorizeRequest,
  buildDeviceCookie,
  buildTokenCookie,
  createSessionToken,
  matchCredential,
  readPairingCode,
} from './security.js';
import { appConfigDir, helpProjectDir } from './paths.js';
import { HelpProject, packagedHelpSources, repoHelpSources } from './help-project.js';
import { RepoHub } from './repo-hub.js';
import { MemoryHub } from './memory-hub.js';
import { PasteStore } from './paste-store.js';
import { SessionIndex } from './session-index.js';
import { SettingsStore } from './settings-store.js';
import {
  remoteAccessStartupLine,
  startupAgentLines,
  supportStartupLine,
  supportStartupLineColored,
} from './startup-summary.js';
import { NotesStore } from './notes-store.js';
import { safeFileName } from './attachments.js';
import { HOST_OWNER, MediaPasses, deviceOwner, serveMedia } from './media-passes.js';
import { DraftStore, workspaceDraftOwners } from './draft-store.js';
import { ScheduledMessageStore } from './scheduled-messages/store.js';
import { RunningInstances } from './scheduled-messages/instances.js';
import { locateShells, pickShell, type ShellLocation } from './shell-locator.js';
import { AppSettingsService } from './app-settings-service.js';
import { watchSessions } from './session-watcher.js';
import { TerminalRegistry } from './terminal-registry.js';
import { attachTerminalSocket } from './terminal-socket.js';
import { VaultCatalog } from './vault/catalog.js';
import { defaultVaultDir } from './vault/paths.js';
import { VaultService } from './vault/service.js';
import { WorkspaceStore } from './workspace-store.js';
import { ProjectLocationStore } from './project-locations.js';
import { WorktreeLinks } from './worktrees/links.js';
import { moveBlockNow } from './worktrees/move-block.js';
import { WorktreePeers, publishedWorktrees } from './worktrees/peers.js';
import { WorktreeService } from './worktrees/service.js';
import { WorktreeStore } from './worktrees/store.js';

const serverDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Verdadero solo dentro del paquete que se publica en npm. Lo inyecta esbuild
 * al empaquetar (`scripts/build-npm.mjs`); corriendo desde el repositorio la
 * variable no existe, y `typeof` sobre algo no declarado responde `undefined`
 * en vez de lanzar.
 *
 * Se decide al compilar y no mirando el disco, por lo mismo que `isProduction`
 * mas abajo: "si existe tal carpeta, entonces…" es justo lo que hace que un dia
 * arranque distinto sin que nadie sepa por que.
 *
 * Cambia cuatro cosas, las cuatro porque un paquete instalado no es este
 * repositorio: la interfaz compilada viaja al lado del servidor en vez de
 * `packages/web/dist`; el directorio por defecto es desde donde el usuario
 * corrio el comando; no hay modo desarrollo que ofrecer, porque el paquete no
 * lleva ni las fuentes de la interfaz ni Vite; y desde el hito 66, la
 * documentacion de la ayuda y la version salen del paquete (`dist/help/`,
 * `__APP_VERSION__`) y no del repositorio.
 */
declare const __PACKAGED__: boolean | undefined;
declare const __APP_VERSION__: string | undefined;
const isPackaged = typeof __PACKAGED__ !== 'undefined' && __PACKAGED__ === true;

const webRoot = isPackaged ? serverDir : path.resolve(serverDir, '../../web');
const webDist = isPackaged ? path.join(serverDir, 'web') : path.join(webRoot, 'dist');
const repoRoot = path.resolve(serverDir, '../../..');

/**
 * La version de la app, para la ayuda (hito 66): la que el paquete trae
 * escrita al compilarse, o la del `package.json` de la raiz del repositorio.
 */
function appVersion(): string {
  if (isPackaged) return typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'unknown';
  try {
    const manifest: unknown = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    const version = (manifest as { version?: unknown } | null)?.version;
    return typeof version === 'string' && version.length > 0 ? version : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Hito 66 (§6.41): de donde sale la documentacion de la carpeta de ayuda. */
const helpSources = isPackaged
  ? () => packagedHelpSources(path.join(serverDir, 'help'))
  : () => repoHelpSources(repoRoot);

/**
 * Modo de servido de la interfaz.
 *
 * Explicito y no adivinado. La alternativa —"si existe `dist/`, servirlo"—
 * parece comoda hasta que alguien corre `pnpm build` una vez y a partir de ahi
 * `pnpm dev` deja de recargar en caliente sin decir por que.
 *
 * `pnpm dev` monta Vite; `pnpm start` sirve los archivos ya compilados.
 */
const isProduction = isPackaged || process.argv.includes('--prod');

/** Sugerencia de directorio para la primera pestana. */
function resolveDefaultCwd(): string {
  const override = process.env['AGENT_WORKBENCH_CWD'];
  if (override !== undefined && override.length > 0) return path.resolve(override);
  // Instalado desde npm, el comando se corre parado en el proyecto donde se va
  // a trabajar, y eso es exactamente `process.cwd()`. Desde el repositorio no
  // sirve: pnpm ejecuta el script dentro de packages/server.
  if (isPackaged) return process.cwd();
  return repoRoot;
}

/**
 * Guardia unica para todas las rutas HTTP.
 *
 * El token llega por query la primera vez (la URL que abrimos) y despues por
 * cookie, porque los assets del SPA no pueden llevarlo en la URL.
 *
 * Con el acceso remoto encendido (hito 37) entra tambien la cookie de un equipo
 * emparejado, y una peticion **sin** credencial puede traer un codigo para
 * emparejarse: si es el vigente, se cambia por esa cookie y se redirige a la
 * raiz, sin el codigo en la direccion. El codigo es una credencial de un solo
 * uso: sigue sin haber ninguna ruta que atienda a quien no presenta nada.
 */
/*
  Las respuestas de texto del servidor no pasan por la web, asi que no hay
  idioma elegido: van en ingles, el idioma por defecto, y en espanol, el de
  siempre (hito 34, D13).
*/
const ORIGIN_REFUSED_TEXT = 'Origin not allowed.\nOrigen no permitido.';
const TOKEN_MISSING_TEXT =
  'The session token is missing. Open the URL the server printed at startup.\n' +
  'Falta el token de sesión. Abre la URL que imprimió el servidor al arrancar.';
/** Al cerrar: cuanto se espera a las listas, hasta cuando se copian conversaciones y cuando se sale pase lo que pase. */
const CLOSE_LISTS_MS = 1_000;
const CLOSE_COPY_MS = 3_500;
const CLOSE_LIMIT_MS = 6_000;

/** Espera a `work`, pero no mas de `ms`. Nunca rechaza. */
async function atMost(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const tooLong = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  await Promise.race([work.catch(() => undefined), tooLong]);
  clearTimeout(timer);
}

const NOT_FOUND_TEXT = 'Not found.\nNo encontrado.';
/** Solo con el acceso remoto andando: a quien llega de otro equipo, como se entra. */
const PAIRING_HINT_TEXT =
  '\n\nFrom another computer: pair it first. On the computer that runs Agent Workbench, open ' +
  '"Remote access" and choose "Pair a device".\n' +
  'Desde otro equipo: primero emparéjalo. En el equipo donde corre Agent Workbench, abre ' +
  '"Acceso remoto" y elige "Emparejar un equipo".';
const PAIRING_REFUSED_TEXT =
  "That pairing code isn't valid or has expired. Ask for a new one in \"Remote access\".\n" +
  'Ese código para emparejar no es válido o venció. Pide uno nuevo en "Acceso remoto".';

function createAuthMiddleware(port: number, token: string, remote: RemoteAccessService) {
  return (request: Request, response: Response, next: NextFunction): void => {
    const authorization = authorizeRequest(request, port, token, remote.verifier());
    if (authorization.ok) {
      const { credential } = authorization;
      if (credential.kind === 'session' && credential.source === 'query') {
        response.setHeader('Set-Cookie', buildTokenCookie(token));
      }
      // La de un equipo se renueva al cargar la pagina, no con cada archivo.
      if (credential.kind === 'device' && request.method === 'GET' && request.path === '/') {
        response.setHeader('Set-Cookie', buildDeviceCookie(credential.credential));
      }
      next();
      return;
    }

    if (authorization.reason !== 'bad-token') {
      response.status(403).type('text/plain').send(ORIGIN_REFUSED_TEXT);
      return;
    }

    // Sin credencial: puede ser un equipo que viene a emparejarse. Solo en la raiz.
    const code = request.method === 'GET' && request.path === '/' ? readPairingCode(request) : null;
    if (code !== null && remote.verifier() !== null) {
      response.setHeader('Cache-Control', 'no-store');
      void remote
        .redeemPairing(code, request.headers['user-agent'])
        .catch(() => null)
        .then((redeemed) => {
          if (redeemed === null) {
            response.status(401).type('text/plain').send(PAIRING_REFUSED_TEXT);
            return;
          }
          response.setHeader('Set-Cookie', buildDeviceCookie(redeemed.credential));
          response.redirect(303, '/');
        });
      return;
    }

    response
      .status(401)
      .type('text/plain')
      .send(remote.verifier() === null ? TOKEN_MISSING_TEXT : TOKEN_MISSING_TEXT + PAIRING_HINT_TEXT);
  };
}

/** El puerto estaba tomado, o no se puede abrir: el servidor cae a uno efimero y lo dice. */
function isPortUnavailable(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'EADDRINUSE' || code === 'EACCES';
}

/** Escucha en loopback. Nunca 0.0.0.0. Rechaza con el error de `listen`. */
function listenOnLoopback(httpServer: HttpServer, port: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      httpServer.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      httpServer.off('error', onError);
      resolve();
    };
    httpServer.once('error', onError);
    httpServer.once('listening', onListening);
    httpServer.listen(port, LOOPBACK_HOST);
  });
}

/** Monta Vite como middleware. El HMR viaja por el mismo servidor HTTP. */
async function mountDevUi(
  app: express.Express,
  httpServer: HttpServer,
): Promise<() => Promise<void>> {
  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({
    root: webRoot,
    appType: 'spa',
    server: { middlewareMode: true, hmr: { server: httpServer } },
  });
  app.use(vite.middlewares);
  return () => vite.close();
}

/**
 * Sirve la interfaz ya compilada.
 *
 * Vite no se importa siquiera en este camino: en produccion no tiene por que
 * estar instalado.
 *
 * El `sendFile` del final es el fallback de una SPA, y **solo** se aplica a
 * rutas que no piden un archivo. Un fallback que atrapa todo es el error
 * clasico de esta configuracion: un asset que falta devuelve el HTML con
 * estado 200, el navegador intenta interpretar `<!doctype html>` como
 * JavaScript y el error que se ve es un `Unexpected token '<'` que no tiene
 * nada que ver con la causa. Pasa de verdad — con un fragmento cargado a
 * demanda, como el resaltador de sintaxis, basta con recompilar mientras
 * alguien tiene la pagina abierta.
 *
 * Se detecta por la extension del ultimo segmento: si la ruta pide un archivo
 * y `express.static` no lo encontro, no existe, y eso es un 404.
 */
const LOOKS_LIKE_FILE = /\.[a-zA-Z0-9]{1,8}$/;

function mountBuiltUi(app: express.Express): () => Promise<void> {
  const indexHtml = path.join(webDist, 'index.html');
  if (!existsSync(indexHtml)) {
    throw new Error(
      `There's no compiled interface in ${webDist}.
Run "pnpm build" before "pnpm start", or use "pnpm dev".`,
    );
  }

  app.use(express.static(webDist, { index: false, maxAge: 0 }));
  app.get(/.*/, (request: Request, response: Response) => {
    if (LOOKS_LIKE_FILE.test(request.path)) {
      response.status(404).type('text/plain').send(NOT_FOUND_TEXT);
      return;
    }
    response.sendFile(indexHtml);
  });

  return () => Promise.resolve();
}

/**
 * Lo que se imprime al arrancar.
 *
 * Las lineas de las CLIs cuentan las **disponibles** (`startup-summary.ts`): con
 * una sola instalada son las de siempre, aunque haya mas registradas.
 */
function describeStartup(
  url: string,
  cwd: string,
  agents: AgentRegistry,
  shell: ShellLocation | null,
  remoteLine: string | null,
): void {
  const agentList: readonly AgentInfo[] = agents.list();
  const line = '-'.repeat(64);
  console.log(`\n${line}`);
  console.log('  Agent Workbench');
  console.log(line);
  console.log(`  URL          ${url}`);
  console.log(`  Mode         ${isProduction ? 'production (compiled interface)' : 'development'}`);
  console.log(`  Directory    ${cwd}`);
  const startupAgents = agentList.map((info) => ({
    id: info.id,
    label: info.label,
    version: info.version,
    resolvedPath: agents.get(info.id)?.location?.resolvedPath ?? null,
    missingMessage: info.missingMessage,
    historyNote: agents.get(info.id)?.adapter.startupHistoryNote?.(info.available) ?? null,
    // Solo la CLI con status line opcional; se imprime debajo de ella si esta instalada.
    statusLine: info.statusLine?.state ?? null,
  }));
  for (const agentLine of startupAgentLines(startupAgents)) console.log(agentLine);
  console.log(`  Console      ${shell === null ? 'not found' : shell.file}`);
  // Solo con el acceso remoto encendido: apagado, el arranque es el de siempre.
  if (remoteLine !== null) console.log(remoteLine);
  // Como apoyar el proyecto (§6.28): una linea, en cada arranque, en color si la consola lo dibuja.
  const colored = process.stdout.isTTY === true && process.env['NO_COLOR'] === undefined;
  console.log(colored ? supportStartupLineColored() : supportStartupLine());
  if (agentList.some((info) => info.environmentNotice === 'child-session-marker')) {
    console.log('');
    console.log('  Note: this process inherited CLAUDE_CODE_CHILD_SESSION, which turns off');
    console.log('  saving the history. It is removed from the tabs\' environment so the');
    console.log('  history and the conversation view work the same.');
  }
  console.log(`${line}\n`);
}

async function main(): Promise<void> {
  const token = createSessionToken();
  const defaultCwd = resolveDefaultCwd();
  // Antes de que nadie lea la configuracion: si quedo en el directorio del
  // nombre viejo, se mueve al nuevo (ver `config-dir-migration.ts`).
  const movedFrom = await migrateLegacyConfigDir();
  if (movedFrom !== null) console.log(`Configuration moved from ${movedFrom} to ${appConfigDir()}`);
  /*
    Los ajustes, antes que las CLIs (Hito 41): dicen cuales apago el usuario
    —esas no se buscan ni se lee su historial— y con que consola abre una nueva.
    Leer nunca escribe (`settings-store.ts`).
  */
  const settings = new SettingsStore();
  await settings.load();
  // Buscar las CLIs no bloquea el arranque: si falta, la UI lo explica. Las
  // consolas del pie se buscan a la vez y son opcionales: sin ninguna, el resto
  // de la app funciona igual.
  const agents = createAgentRegistry(settings.get().agents.disabled, settings.get().agents.default);
  const [, shells] = await Promise.all([agents.locateAll(), locateShells()]);
  const shell: ShellLocation | null = pickShell(shells, settings.get().console.shell);
  // Lo que cada CLI encontrada instala en la carpeta de la app: recien ahora,
  // con la carpeta ya en su lugar (A1 del hito 27).
  await agents.prepareAll();
  // Antes del primer `spawn`: en macOS node-pty llega con su binario auxiliar
  // sin permiso de ejecucion, y sin esto ninguna pestana abre (`pty-helper.ts`).
  ensurePtyHelperExecutable();

  const store = new WorkspaceStore();
  // Que sesiones escondio el usuario de la barra lateral. Se carga antes del
  // indice: si no, el primer envio las mostraria todas y desapareceria solas.
  const archived = new ArchivedSessions();
  await archived.load();
  /*
    La copia propia (hito 28), en este orden y todo antes de `index.start()`
    (C4): los ajustes dicen la carpeta, el catalogo lee sus cabeceras —con la
    copia apagada y sin carpeta, un `readdir` que falla y nada mas; no escribe—,
    el indice mezcla esas sesiones con las nativas al emitir, y el servicio
    decide cuando corre cada pasada.
  */
  const catalog = new VaultCatalog();
  await catalog.load(settings.get().vault.dir ?? defaultVaultDir());
  /*
    Las ramas aparte que creo la app (hito 48, §6.38). Antes del indice: de
    ahi sale en que proyecto cae la sesion de una rama ya quitada.
  */
  const worktreeStore = new WorktreeStore();
  await worktreeStore.load();
  // Las que creo en otras PCs con el mismo respaldo (§13.17): las llena el respaldo, si esta encendido.
  const worktreePeers = new WorktreePeers();
  const worktreeLinks = new WorktreeLinks(worktreeStore, worktreePeers);
  /*
    A donde se movio la carpeta de cada proyecto en esta PC (hito 56, §13.14).
    Tambien antes del indice: de ahi sale en que proyecto cae el historial de
    una carpeta que ya no esta. Leer nunca escribe.
  */
  const projectLocations = new ProjectLocationStore();
  await projectLocations.load();
  /*
    El indice lee el historial de cada CLI a traves de su adaptador, y al leer
    le ensena al adaptador lo que haga falta —con Claude Code, que variante de
    modelo usa la instalacion—. Va antes que el registro de terminales porque
    le dice de que CLI es una sesion que se reanuda.
  */
  const index = new SessionIndex(agents, archived, catalog, worktreeLinks, projectLocations);
  const vault = new VaultService({ agents, index, archived, settings, catalog, platform: process.platform });
  vault.start();
  // Hito 66 (§6.41): la carpeta de ayuda. Se arma al pedirla; al arrancar, solo se pone al dia si ya existe (E7).
  const helpProject = new HelpProject({ dir: helpProjectDir(), sources: helpSources, version: appVersion() });
  const registry = new TerminalRegistry(
    agents,
    shell,
    store,
    (sessionId) => index.agentOf(sessionId),
    (cwd) => worktreeLinks.tabWorktree(cwd),
    // Hito 60: el esfuerzo al abrir de Ajustes; el registro lo valida contra la CLI al lanzar.
    (agent) => settings.get().agents.launchEffort[agent] ?? null,
    // Hito 61: y el modelo al abrir; el registro lo valida y lo pide solo para una conversacion que empieza.
    (agent) => settings.get().agents.launchModel[agent] ?? null,
    // Hito 66: en la carpeta de ayuda, toda pestana de agente arranca en solo lectura (E6).
    (cwd) => helpProject.contains(cwd),
    // Hito 68: el modo de permiso al abrir de Ajustes.
    (agent) => settings.get().agents.launchMode[agent] ?? null,
  );
  const worktrees = new WorktreeService({
    store: worktreeStore,
    registry,
    peers: worktreePeers,
    projectCwd: (projectKey) => index.getProjects().find((project) => project.key === projectKey)?.cwd ?? null,
    findSession: (agent, sessionId) => index.find(agent, sessionId),
    // Hito 49: las conversaciones de una rama (para dejarle un pedido a su autor) y la respuesta del revisor.
    sessionsUnder: (folder) => {
      const root = path.resolve(folder);
      return index
        .getProjects()
        .flatMap((project) => project.sessions)
        .filter((session) => {
          if (session.archived || session.cwd.length === 0) return false;
          const relative = path.relative(root, path.resolve(session.cwd));
          return relative.length === 0 || (!relative.startsWith('..') && !path.isAbsolute(relative));
        });
    },
    history: (agent) => agents.get(agent)?.adapter.history ?? null,
    // Hito 62: al quitar una rama, sigue en la principal la conversacion de la CLI que sabe pasarla, como en "Rama".
    movesConversations: (agent) => agents.get(agent)?.adapter.capabilities.moveToWorktree === true,
    // Hito 69: las demas CLIs (Antigravity, Pi) continuan en la principal por `↪` con el historial arriba.
    continuesConversations: true,
    // Hito 54: pasar una conversacion a una rama cierra su CLI: no con el agente trabajando ni con algo esperandolo.
    moveBlocker: (terminalId) => {
      const tab = registry.get(terminalId);
      const adapter = tab === null || tab.agent === null ? null : (agents.get(tab.agent)?.adapter ?? null);
      const launchedAt = registry.launchedAtOf(terminalId);
      return moveBlockNow({
        activity: registry.activityOf(terminalId),
        pending: conversations.hasPending(terminalId),
        // Hito 55: la CLI que no publica su estado (Codex) trabaja si su historial tiene un turno abierto.
        history:
          tab !== null && adapter !== null && adapter.status === null && launchedAt !== null && tab.sessionId.length > 0
            ? { follow: () => adapter.history.follow({ cwd: tab.cwd, sessionId: tab.sessionId }), launchedAt }
            : null,
      });
    },
    // Hito 55: la CLI que pasa la conversacion a otra carpeta por su API (OpenCode), con su ubicacion de ahora.
    sessionMover: (agent) => {
      const entry = agents.get(agent);
      const support = entry?.adapter.sessionMove;
      if (entry === null || support === undefined) return null;
      const location = (): CliLocation => {
        if (entry.location === null) throw new Error(`${entry.adapter.label} isn't available.`);
        return entry.location;
      };
      return {
        label: entry.adapter.label,
        available: async (target) => support.available(location(), target),
        move: async (target, to) => support.move(location(), target, to),
      };
    },
  });
  /*
    Las ramas aparte en el respaldo (§13.17): la pasada publica las de esta PC, y
    lo que dicen las otras ubica las conversaciones que solo estan ahi y se
    ofrece en los `+`. Lo que llega avisa igual que un cambio de aca; publicarlo
    de nuevo no hace falta, y `worktreesChanged` se da cuenta solo.
  */
  vault.attachWorktrees({
    list: () => publishedWorktrees(worktreeStore.list()),
    onPeers: (lists) => {
      if (worktreePeers.set(lists)) worktrees.peersChanged();
    },
  });
  // Crear o quitar una rama cambia en que proyecto cae cada sesion y la etiqueta de cada pestana.
  worktrees.on('changed', () => {
    void index.refreshWorktrees();
    void registry.refreshWorktrees();
    vault.worktreesChanged();
  });
  // Hito 49: la conversacion de un revisor se anota cuando su CLI la descubre, haya o no una ventana mirando.
  registry.on('session', (terminalId: TerminalId) => {
    worktrees.noteReviewSession(terminalId).catch((error: unknown) => {
      console.warn(`[worktrees] couldn't note the review session of ${terminalId.slice(0, 8)}:`, error);
    });
  });
  // La consola de las nuevas y las CLIs apagadas, desde Ajustes (Hito 41, §6.32).
  const appSettings = new AppSettingsService({
    settings,
    agents,
    shells,
    onShellChange: (next) => registry.setShell(next),
    onDefaultAgentChange: (next) => {
      agents.setPreferredDefault(next);
    },
  });
  // Notas sueltas del usuario. Se cargan antes de aceptar conexiones: el
  // primer mensaje de cada socket ya lleva la lista.
  const notes = new NotesStore();
  await notes.load();
  // Hito 59 (§13.16): el respaldo copia las notas de esta PC y ofrece las de otras.
  vault.attachNotes(notes);
  // Lo escrito y sin mandar en el cuadro de cada pestana (§6.29). Tambien antes
  // de aceptar conexiones: el primer mensaje de cada socket lleva los suyos.
  const drafts = new DraftStore();
  await drafts.load();
  // Los mensajes programados (hito 51, §6.39), por lo mismo: el primer mensaje de cada socket los lleva.
  const scheduled = new ScheduledMessageStore();
  await scheduled.load();
  // Hito 52: esta instancia, anotada mientras corre, para que otra sepa que no esta sola.
  const instances = new RunningInstances();
  await instances.register();
  /*
    El reloj de los mensajes programados arranca cuando terminan de restaurarse
    las pestanas: antes no sabria cual es la de cada mensaje.
  */
  let markRestored: () => void = () => undefined;
  const restored = new Promise<void>((resolve) => {
    markRestored = resolve;
  });
  /*
    Las conversaciones siguen cada sesion con el seguidor de su adaptador, y
    avisan que la CLI espera algo con el estado que publica ese mismo adaptador.
    El vigilante de estado y el registro de variantes son de cada adaptador y
    nadie mas los construye: un solo sondeo por CLI, y el medidor ve lo que
    aprendio el indice.
  */
  const conversations = new ConversationHub(registry, agents);
  const repos = new RepoHub(registry);
  // Memoria compartida de cada proyecto: `.agents/memory/`. Es lo unico que
  // escribe dentro de un proyecto, y solo cuando el usuario lo confirma.
  const memory = new MemoryHub(registry);
  const pasteStore = new PasteStore();

  const app = express();
  app.disable('x-powered-by');

  const httpServer = createServer(app);

  /*
    Puerto efimero en loopback, como siempre. Con el acceso remoto encendido
    (hito 37), el puerto fijo de los ajustes: un tunel SSH necesita uno que no
    cambie. **Sigue siendo loopback**: el otro equipo llega por el tunel, no por
    la red. Si el fijo esta tomado —otra instancia de la app, otro programa— se
    cae al efimero y se avisa, antes que no arrancar.
  */
  const remoteSettings = settings.get().remote;
  let listeningFixed = false;
  let fixedPortBusy = false;
  if (remoteSettings.enabled) {
    try {
      await listenOnLoopback(httpServer, remoteSettings.port);
      listeningFixed = true;
    } catch (error) {
      if (!isPortUnavailable(error)) throw error;
      fixedPortBusy = true;
    }
  }
  if (!listeningFixed) await listenOnLoopback(httpServer, 0);

  const address = httpServer.address();
  if (address === null || typeof address === 'string') {
    throw new Error("Couldn't determine the assigned port.");
  }
  const { port } = address;

  const remote = new RemoteAccessService({
    settings,
    store: new RemoteDevicesStore(),
    listening: { port, fixed: listeningFixed, fixedPortBusy },
  });
  await remote.load();

  app.use(createAuthMiddleware(port, token, remote));

  // La descarga usa la misma cookie y guardia que la interfaz, tambien por el tunel.
  app.get('/api/notes/files/:fileId', async (request: Request, response: Response) => {
    const fileId = request.params['fileId'];
    const file = typeof fileId === 'string' ? await notes.readFile(fileId) : null;
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (file === null) {
      response.status(404).type('text/plain').send(NOT_FOUND_TEXT);
      return;
    }
    response.attachment(safeFileName(file.name));
    response.type('application/octet-stream').send(Buffer.from(file.data, 'base64'));
  });

  /*
    Las imagenes y los PDF del visor (Hito 65, §6.4): la ruta recibe un pase,
    nunca un nombre de archivo, y el pase vale solo para quien lo pidio, la PC
    o ese equipo. Al servir se vuelve a mirar todo (`media-passes.ts`).
  */
  const mediaPasses = new MediaPasses();
  /*
    Una pagina web formateada (§6.4.2): el mismo pase, por una ruta aparte y
    siempre igual. Asi la interfaz puede decirle al navegador que el marco no va
    a ningun otro lado (`interfacePolicy`).
  */
  const pagePasses = new MediaPasses<PageGrant>();
  remote.onRevoked((deviceId) => {
    mediaPasses.revokeDevice(deviceId);
    pagePasses.revokeDevice(deviceId);
  });
  /** De quien es una peticion: la PC, o un equipo emparejado. */
  const ownerOf = (request: Request): string | null => {
    const credential = matchCredential(request, token, remote.verifier());
    return credential === null ? null : credential.kind === 'device' ? deviceOwner(credential.deviceId) : HOST_OWNER;
  };
  app.get('/api/files/media/:pass', (request: Request, response: Response) => {
    const owner = ownerOf(request);
    const pass = request.params['pass'];
    const grant = owner === null || typeof pass !== 'string' ? null : mediaPasses.redeem(pass, owner);
    if (grant === null) {
      response.setHeader('Cache-Control', 'no-store');
      response.status(404).type('text/plain').send(NOT_FOUND_TEXT);
      return;
    }
    void serveMedia(request, response, grant);
  });
  app.get(FILE_PAGE_PATH, (request: Request, response: Response) => {
    const owner = ownerOf(request);
    const pass = request.query[FILE_PAGE_PASS_PARAM];
    const grant = owner === null || typeof pass !== 'string' ? null : pagePasses.redeem(pass, owner);
    if (grant === null) {
      response.setHeader('Cache-Control', 'no-store');
      response.status(404).type('text/plain').send(NOT_FOUND_TEXT);
      return;
    }
    void servePage(request, response, grant);
  });
  // Lo que sigue es la interfaz, en desarrollo o compilada: con su regla de marcos.
  app.use((request: Request, response: Response, next: NextFunction) => {
    response.setHeader('Content-Security-Policy', interfacePolicy(request.headers.host));
    next();
  });
  const closeUi = isProduction ? mountBuiltUi(app) : await mountDevUi(app, httpServer);

  const detachSocket = attachTerminalSocket({
    pasteStore,
    httpServer,
    port,
    token,
    appSettings,
    registry,
    index,
    archived,
    notes,
    drafts,
    conversations,
    repos,
    memory,
    agents,
    defaultCwd,
    vault,
    remote,
    worktrees,
    locations: projectLocations,
    scheduled,
    restored,
    instances,
    mediaPasses,
    pagePasses,
    helpProject,
  });

  // El indice arranca en segundo plano: 3,2 s en frio no pueden demorar la URL.
  /*
    Temporales de arranques anteriores.

    Un cierre sin gracia no pasa por el borrado de cada pestana, asi que la
    carpeta puede traer imagenes de la sesion pasada. Se limpia en segundo
    plano: nada del arranque depende de esto.
  */
  void pasteStore.purgeStale();
  void helpProject.refreshIfPresent().catch((error: unknown) => {
    console.warn('[help] the help folder could not be updated:', error instanceof Error ? error.message : String(error));
  });

  void index.start();
  const stopWatching = watchSessions(index, conversations, agents);
  // Lo que el watcher no ve de una CLI que se relee sola (§10.10).
  conversations.on('historyGrew', (agent, filePath) => void index.refreshPath(agent, filePath));

  /*
    Las pestanas del arranque anterior tambien van en segundo plano: relanzar
    varias sesiones lleva su tiempo y la UI las va viendo aparecer.

    Se cargan aunque no haya ninguna CLI disponible: la restauracion es la que
    guarda aparte las pestanas que no puede mostrar, y sin ella el primer cambio
    —abrir una consola— reescribiria el archivo sin ninguna.
  */
  if (process.env['AGENT_WORKBENCH_NO_RESTORE'] !== '1') {
    void store
      .load()
      .then(async (state) => {
        /*
          Un borrador sin pestana en el archivo no lo va a pedir nadie: la cerro
          una build anterior, que no los borra, o su carpeta ya no existe (§6.29).
          Sin restaurar no se sabe cuales son, y no se toca ninguno. Lo mismo con
          lo programado (hito 51), salvo lo que se mantuvo al cerrar su pestana.
        */
        const owners = workspaceDraftOwners(state);
        drafts.retainOnly(owners);
        await scheduled.retainOnly(owners).catch((error: unknown) => {
          console.warn("[scheduled] couldn't drop the messages of closed tabs:", error);
        });
        if (state.tabs.length === 0 && state.foreignTabs.length === 0) return;
        if (agents.anyAvailable()) {
          console.log(`Restoring ${state.tabs.length} tab(s) from the previous run...`);
        }
        return registry.restore(state);
      })
      .finally(markRestored);
  } else {
    markRestored();
  }

  const url = `http://${LOOPBACK_HOST}:${port}/?${TOKEN_QUERY_PARAM}=${token}`;
  const remoteStatus = remote.status();
  describeStartup(
    url,
    defaultCwd,
    agents,
    shell,
    remoteAccessStartupLine(remoteStatus.state, remoteStatus.port, remote.pairedDevices),
  );
  // Escape para desarrollo y pruebas automatizadas: arrancar sin abrir nada.
  if (process.env['AGENT_WORKBENCH_NO_OPEN'] !== '1') openBrowser(url);

  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    const startedAt = Date.now();
    console.log('\nClosing Agent Workbench...');
    // Pase lo que pase se sale: nada de lo de abajo puede dejar la app colgada.
    setTimeout(() => process.exit(0), CLOSE_LIMIT_MS);

    stopWatching();
    detachSocket();
    /*
      Antes de tocar las CLIs: las notas, y las listas que leen las otras PCs
      (§13.16, §13.17). Son pocos KB; cerrar las CLIs puede tardar, y con la X de
      la ventana hay unos 5 s para todo.
    */
    void atMost(Promise.all([notes.flush(), vault.flushLists()]), CLOSE_LISTS_MS).then(() => closeAll(startedAt));
  };

  const closeAll = (startedAt: number): void => {
    // Las conversaciones que tuvieron una CLI en este arranque: lo ultimo de cada una sale ahora (§13.5).
    const live = registry
      .list()
      .flatMap(({ agent, sessionId, sleeping }) => (agent !== null && sessionId.length > 0 && !sleeping ? [{ agent, sessionId }] : []));
    conversations.disposeAll();
    /*
      Suelta los adaptadores ya, y la promesa espera lo que alguno tiene que
      terminar: el `serve` de OpenCode (hito 29), que corre sin consola
      compartida y no muere con el Ctrl+C. Nunca rechaza.
    */
    const agentsDisposed = agents.disposeAll();
    repos.disposeAll();
    void memory.disposeAll();
    // Los procesos no sobreviven al cierre; las pestanas si, en disco.
    const exited = registry.disposeAll();
    // La copia propia saca lo que esperaba su calma y suelta lo suyo; lo que no alcance se copia en el proximo arranque.
    const copied = vault.close({ live, exited, until: startedAt + CLOSE_COPY_MS });
    remote.dispose();

    void Promise.all([
      copied,
      store.flush(),
      archived.flush(),
      notes.flush(),
      drafts.flush(),
      // Lo que esta instancia tenia reservado sin haber escrito nada lo puede tomar otra (hito 51).
      scheduled.flush().then(() => scheduled.releaseReserved()),
      instances.unregister(),
      remote.flush(),
      worktreeStore.flush(),
      agentsDisposed,
    ])
      .catch(() => undefined)
      .then(() => closeUi())
      .catch(() => undefined)
      .finally(() => {
        httpServer.close(() => process.exit(0));
        // Si alguna conexion no cierra, no nos quedamos colgados.
        setTimeout(() => process.exit(0), 2_000).unref();
      });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  /*
    Cerrar la ventana de la consola con la X (01-12-2026). En Windows llega como
    SIGHUP: sin atenderlo el proceso muere en el acto (36 ms, medido), sin guardar
    ni copiar nada; atendiendolo, Windows da unos 5 s. Solo ahi: en macOS y Linux
    SIGHUP es tambien lo que `nohup` hace ignorar, y engancharlo cerraria un
    servidor que alguien dejo corriendo a proposito.
  */
  if (process.platform === 'win32') process.on('SIGHUP', shutdown);
}

main().catch((error: unknown) => {
  // Los errores de red y de spawn traen `code`/`errno` pero no `message`, y
  // salen como "{}" si se los imprime directo. Los desarmamos a mano.
  const detail =
    error instanceof Error
      ? (error.stack ?? error.message)
      : typeof error === 'object' && error !== null
        ? JSON.stringify(error, Object.getOwnPropertyNames(error))
        : String(error);
  console.error(`Agent Workbench couldn't start:\n${detail}`);
  process.exit(1);
});
