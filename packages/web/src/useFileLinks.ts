/**
 * Lo que el hilo abre o muestra de lo que nombra el agente.
 *
 *  - **Del proyecto** (§6.33): un archivo se abre en Archivos, y desde el
 *    23-10-2026 una carpeta, en el explorador del sistema. `project-paths.ts`
 *    saca los candidatos y aca se le pregunta al servidor cuales existen
 *    (`files.check`).
 *  - **Imagenes, videos, y lo de afuera** (§6.33.1, 21-12-2026): las imagenes
 *    que nombra, del proyecto o de afuera, se ven debajo del parrafo que las
 *    nombra (desde el 25-12-2026, tambien los videos), y una carpeta o un archivo
 *    de afuera se abre en el explorador del sistema (un archivo, elegido en su
 *    carpeta: nunca se abre). Aca se pregunta por
 *    **mensajes** (`files.named`), no por rutas: la pagina no nombra una ruta
 *    de afuera (§2.4), y el servidor la lee del texto de ese mensaje.
 *
 * Lo que no es puro:
 *
 *  - **Se pregunta por tandas**, y solo lo de los mensajes que todavia no se
 *    miraron. Una conversacion larga no vuelve a preguntar todo con cada
 *    mensaje nuevo.
 *  - **Lo que no estaba se vuelve a preguntar cuando el agente lo nombra otra
 *    vez**: "voy a escribir `docs/plan.md`" todavia no es un enlace, y el
 *    "listo, quedo en `docs/plan.md`" de despues vuelve enlace a los dos. Con lo
 *    de afuera igual: se abre con el primer mensaje que lo confirmo. Una
 *    miniatura, en cambio, es de su mensaje: la de uno viejo no se dibuja si la
 *    imagen o el video cambio despues (`replaced`).
 *  - **Lo de cada pestana va aparte**: la misma ruta relativa es otro archivo en
 *    otro proyecto. Al cerrar la pestana se olvida.
 *  - **Con el socket caido no se pierde nada**: lo que estaba en camino se
 *    vuelve a mirar al reconectar.
 *
 * Lo del proyecto se apaga con un servidor anterior o con la solapa Archivos
 * escondida en Ajustes; lo otro, solo con un servidor anterior (`namedPaths`).
 * Las dos apagadas devuelven null, y el hilo queda como antes: texto.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FILES_CHECK_MAX_PATHS,
  FILES_NAMED_MAX_EVENTS,
  namedLinkMentionOf,
  namedMentionKey,
  namedMentionOf,
  namedPathsOf,
  type ConversationEvent,
  type NamedMention,
  type NamedPathInfo,
  type ShownPathKind,
  type TerminalId,
} from '@agent-workbench/shared';
import type { AgentConnection } from './connection.js';
import type { CodeLink, CodeLinkResolver, LocalLinkResolver } from './Markdown.js';
import {
  pathCandidates,
  pathsToCheck,
  projectLinkPathOf,
  projectPathOf,
  shownAsThumbnails,
  withChecked,
  type PathKind,
  type ProjectRoot,
} from './project-paths.js';

/** Cuantas rutas se preguntan, como mucho, por cada vez que cambia el hilo. */
const MAX_PATHS_PER_PASS = 1_000;

/** Una imagen, o un video, que nombro un mensaje del agente y se dibuja debajo (§6.33.1). */
export interface NamedImage {
  kind: ShownPathKind;
  eventId: string;
  /** Su posicion en `namedPathsOf` del texto del mensaje: con ella se pide. */
  index: number;
  /** La ruta ya leida: la del pie del visor. */
  path: string;
  /** Con que se la reconoce en el texto de cada parrafo (`namedMentionKey`). */
  key: string;
}

/** La direccion de una miniatura: con pase, o null si ya no se puede mostrar. */
export interface NamedMedia {
  url: string | null;
  receivedAt: number;
}

export interface FileLinks {
  /** La accion de una mencion entre acentos graves, o null si no se abre. */
  code: CodeLinkResolver;
  /** Lo mismo para el destino de un enlace de Markdown. */
  link: LocalLinkResolver;
  /** Las imagenes y los videos de un mensaje que se dibujan, en orden. [] si ninguno. */
  imagesOf: (eventId: string) => readonly NamedImage[];
  /** Las claves de lo que nombra un texto: debajo de que parrafo va cada imagen. */
  keysIn: (text: string) => readonly string[];
  /** La ultima direccion que llego de una imagen, o nada si no se pidio. */
  media: (image: NamedImage) => NamedMedia | undefined;
  /** Pide una direccion nueva: la de antes pudo vencer. */
  requestMedia: (image: NamedImage) => void;
  /** Muestra la imagen en su carpeta, en el explorador del sistema. null en un equipo remoto. */
  reveal: ((image: NamedImage) => void) | null;
  /** Un video abierto en grande arranco o se detuvo: el narrador espera (§6.40). */
  onVideoPlaying: (playing: boolean) => void;
}

interface TabPaths {
  known: Map<string, PathKind | null>;
  /** Lo que se pregunto y todavia no volvio. */
  pending: Set<string>;
  /** Los mensajes cuyas menciones ya se miraron. */
  scanned: WeakSet<ConversationEvent>;
}

interface TabNamed {
  /** Lo que el servidor confirmo de cada mensaje del agente. */
  byEvent: Map<string, readonly NamedPathInfo[]>;
  /** Con que mensaje se abre cada ruta de afuera: el primero que la confirmo. */
  outside: Map<string, { eventId: string; index: number }>;
  /** Lo que se pregunto de cada mensaje: si su texto nombra otra cosa, se pregunta de nuevo. */
  asked: Map<string, string>;
  /** Los mensajes preguntados que todavia no volvieron. */
  pending: Set<string>;
  scanned: WeakSet<ConversationEvent>;
}

interface MediaRequest {
  id: string;
  terminalId: TerminalId;
  eventId: string;
  index: number;
  /** false si quedo en la cola del socket: sale sola al reconectar. */
  sent: boolean;
}

/** El texto del agente en un mensaje, como lo lee el servidor (`agentTextOf`). */
function agentTextOf(event: ConversationEvent): string {
  if (event.role !== 'assistant') return '';
  return event.parts
    .filter((part) => part.kind === 'text')
    .map((part) => (part.kind === 'text' ? part.text : ''))
    .join('\n');
}

const mediaId = (terminalId: TerminalId, eventId: string, index: number): string => `${terminalId}\u0000${eventId}\u0000${index}`;

export function useFileLinks(options: {
  connection: AgentConnection;
  agent: string | null;
  /** Los enlaces del proyecto (§6.33): el servidor los contesta y la solapa Archivos esta. */
  enabled: boolean;
  /** Las imagenes y lo de afuera (§6.33.1): el servidor dijo `namedPaths`. */
  namedEnabled: boolean;
  terminalId: TerminalId | null;
  cwd: string;
  platform: string;
  events: readonly ConversationEvent[];
  /** Las pestanas que existen: lo de una que se cerro se olvida. */
  liveTerminalIds: readonly TerminalId[];
  onOpen: (relativePath: string) => void;
  /**
   * Abre una carpeta del proyecto en el explorador del sistema (23-10-2026), y
   * su presencia dice si se puede abrir algo ahi: null en una ventana que entro
   * como equipo remoto, porque se abriria en el escritorio del anfitrion. Lo de
   * afuera queda entonces como texto, y las miniaturas se ven igual.
   */
  onOpenFolder: ((relativePath: string) => void) | null;
  onVideoPlaying: (playing: boolean) => void;
}): FileLinks | null {
  const {
    connection,
    agent,
    enabled,
    namedEnabled,
    terminalId,
    cwd,
    platform,
    events,
    liveTerminalIds,
    onOpen,
    onOpenFolder,
    onVideoPlaying,
  } = options;
  const tabs = useRef(new Map<TerminalId, TabPaths>());
  const requests = useRef(new Map<string, { terminalId: TerminalId; paths: string[] }>());
  const named = useRef(new Map<TerminalId, TabNamed>());
  const namedRequests = useRef(new Map<string, { terminalId: TerminalId; eventIds: string[] }>());
  const mediaRequests = useRef(new Map<string, MediaRequest>());
  const nextRequest = useRef(0);
  // Lo que se sabe cambio: el hilo vuelve a preguntar que es enlace.
  const [version, setVersion] = useState(0);
  // El socket volvio: lo que estaba en camino se mira otra vez.
  const [reconnects, setReconnects] = useState(0);
  const [medias, setMedias] = useState<ReadonlyMap<string, NamedMedia>>(new Map());

  const root = useMemo<ProjectRoot>(() => ({ cwd, platform, agent: agent ?? undefined }), [cwd, platform, agent]);
  // La plataforma, para las claves de lo que llega: la del servidor no cambia con la pestana.
  const platformRef = useRef(platform);
  platformRef.current = platform;

  useEffect(() => {
    const offMessage = connection.onMessage((message) => {
      if (message.type === 'files.checked') {
        const request = requests.current.get(message.requestId);
        if (request === undefined) return;
        requests.current.delete(message.requestId);
        const tab = tabs.current.get(request.terminalId);
        if (tab === undefined) return;
        for (const path of request.paths) tab.pending.delete(path);
        tab.known = withChecked(tab.known, request.paths, message.existing, message.directories);
        setVersion((current) => current + 1);
        return;
      }
      if (message.type === 'files.namedChecked') {
        const request = namedRequests.current.get(message.requestId);
        if (request === undefined) return;
        namedRequests.current.delete(message.requestId);
        const tab = named.current.get(request.terminalId);
        if (tab === undefined) return;
        const answered = new Map(message.events.map((each) => [each.eventId, each.paths]));
        for (const eventId of request.eventIds) {
          tab.pending.delete(eventId);
          // Uno que el servidor no tiene, o que no nombra nada que este: nada.
          const paths = answered.get(eventId) ?? [];
          tab.byEvent.set(eventId, paths);
          for (const path of paths) {
            if (path.place !== 'outside') continue;
            const key = namedMentionKey(path, platformRef.current);
            if (!tab.outside.has(key)) tab.outside.set(key, { eventId, index: path.index });
          }
        }
        setVersion((current) => current + 1);
        return;
      }
      if (message.type === 'files.namedMediaReady') {
        const request = mediaRequests.current.get(message.requestId);
        if (request === undefined) return;
        mediaRequests.current.delete(message.requestId);
        setMedias((current) => new Map(current).set(request.id, { url: message.url, receivedAt: Date.now() }));
      }
    });
    const offReopen = connection.onReopen(() => {
      // Las respuestas de lo que salio por el socket caido no llegan nunca.
      requests.current.clear();
      namedRequests.current.clear();
      for (const tab of tabs.current.values()) {
        tab.pending.clear();
        tab.scanned = new WeakSet();
      }
      for (const tab of named.current.values()) {
        tab.pending.clear();
        tab.asked.clear();
        tab.scanned = new WeakSet();
      }
      // Una direccion pedida que ya habia salido no va a volver: se pide de nuevo.
      for (const [requestId, request] of [...mediaRequests.current]) {
        if (!request.sent) {
          request.sent = true;
          continue;
        }
        mediaRequests.current.delete(requestId);
        nextRequest.current += 1;
        const retry = `named-media-${nextRequest.current}`;
        const sent = connection.send({
          type: 'files.namedMedia',
          terminalId: request.terminalId,
          requestId: retry,
          eventId: request.eventId,
          index: request.index,
        });
        mediaRequests.current.set(retry, { ...request, sent });
      }
      setReconnects((current) => current + 1);
    });
    return () => {
      offMessage();
      offReopen();
    };
  }, [connection]);

  useEffect(() => {
    const live = new Set(liveTerminalIds);
    for (const id of [...tabs.current.keys()]) if (!live.has(id)) tabs.current.delete(id);
    for (const id of [...named.current.keys()]) if (!live.has(id)) named.current.delete(id);
    setMedias((current) => {
      const kept = [...current].filter(([id]) => live.has(id.slice(0, id.indexOf('\u0000')) as TerminalId));
      return kept.length === current.size ? current : new Map(kept);
    });
  }, [liveTerminalIds]);

  // Los archivos y las carpetas del proyecto (§6.33).
  useEffect(() => {
    if (!enabled || terminalId === null || cwd.length === 0) return;
    let tab = tabs.current.get(terminalId);
    if (tab === undefined) {
      tab = { known: new Map(), pending: new Set(), scanned: new WeakSet() };
      tabs.current.set(terminalId, tab);
    }

    const fresh = new Set<string>();
    for (const event of events) {
      if (tab.scanned.has(event)) continue;
      tab.scanned.add(event);
      // Lo del usuario se muestra tal cual, sin marcado (§6.27): ahi no hay enlaces.
      if (event.role !== 'assistant') continue;
      for (const part of event.parts) {
        if (part.kind !== 'text') continue;
        for (const path of pathCandidates(part.text, root)) fresh.add(path);
      }
    }

    const asking = pathsToCheck([...fresh], tab.known, tab.pending).slice(0, MAX_PATHS_PER_PASS);
    for (let from = 0; from < asking.length; from += FILES_CHECK_MAX_PATHS) {
      const paths = asking.slice(from, from + FILES_CHECK_MAX_PATHS);
      nextRequest.current += 1;
      const requestId = `files-${nextRequest.current}`;
      requests.current.set(requestId, { terminalId, paths });
      for (const path of paths) tab.pending.add(path);
      connection.send({ type: 'files.check', terminalId, requestId, paths });
    }
  }, [connection, enabled, terminalId, cwd, root, events, reconnects]);

  // Las imagenes y lo de afuera (§6.33.1): se pregunta por mensaje.
  useEffect(() => {
    if (!namedEnabled || terminalId === null || cwd.length === 0) return;
    let tab = named.current.get(terminalId);
    if (tab === undefined) {
      tab = { byEvent: new Map(), outside: new Map(), asked: new Map(), pending: new Set(), scanned: new WeakSet() };
      named.current.set(terminalId, tab);
    }

    const asking: string[] = [];
    for (const event of events) {
      if (tab.scanned.has(event)) continue;
      tab.scanned.add(event);
      if (event.role !== 'assistant' || tab.pending.has(event.eventId)) continue;
      const mentions = namedPathsOf(agentTextOf(event), root);
      if (mentions.length === 0) continue;
      // El mismo mensaje con otro texto (una CLI que lo escribe de a partes): se pregunta solo si nombra otra cosa.
      const keys = mentions.map((mention) => namedMentionKey(mention, platform)).join('\n');
      if (tab.asked.get(event.eventId) === keys) continue;
      tab.asked.set(event.eventId, keys);
      asking.push(event.eventId);
    }

    for (let from = 0; from < asking.length; from += FILES_NAMED_MAX_EVENTS) {
      const eventIds = asking.slice(from, from + FILES_NAMED_MAX_EVENTS);
      nextRequest.current += 1;
      const requestId = `named-${nextRequest.current}`;
      namedRequests.current.set(requestId, { terminalId, eventIds });
      for (const eventId of eventIds) tab.pending.add(eventId);
      connection.send({ type: 'files.named', terminalId, requestId, eventIds });
    }
  }, [connection, namedEnabled, terminalId, cwd, root, platform, events, reconnects]);

  const requestMedia = useCallback(
    (image: NamedImage): void => {
      if (terminalId === null) return;
      const id = mediaId(terminalId, image.eventId, image.index);
      // Una en camino alcanza.
      if ([...mediaRequests.current.values()].some((request) => request.id === id)) return;
      nextRequest.current += 1;
      const requestId = `named-media-${nextRequest.current}`;
      const sent = connection.send({ type: 'files.namedMedia', terminalId, requestId, eventId: image.eventId, index: image.index });
      mediaRequests.current.set(requestId, { id, terminalId, eventId: image.eventId, index: image.index, sent });
    },
    [connection, terminalId],
  );

  return useMemo(() => {
    if ((!enabled && !namedEnabled) || terminalId === null) return null;
    const known = enabled ? tabs.current.get(terminalId)?.known : undefined;
    const tab = namedEnabled ? named.current.get(terminalId) : undefined;
    const revealAt = (eventId: string, index: number): void => {
      connection.send({ type: 'files.namedReveal', terminalId, eventId, index });
    };

    // Lo de afuera que el servidor confirmo, en el explorador del sistema: nunca desde un equipo remoto.
    const outsideLinkOf = (mention: NamedMention | null): CodeLink | null => {
      if (mention === null || mention.place !== 'outside' || onOpenFolder === null) return null;
      const target = tab?.outside.get(namedMentionKey(mention, platform));
      return target === undefined ? null : { open: () => revealAt(target.eventId, target.index), explorer: true };
    };
    // Del proyecto, un archivo se abre en Archivos; una carpeta, en el explorador del sistema.
    const projectLinkOf = (path: string | null): CodeLink | null => {
      if (path === null) return null;
      const kind = known?.get(path) ?? null;
      if (kind === 'file') return { open: () => onOpen(path), explorer: false };
      if (kind === 'directory' && onOpenFolder !== null) return { open: () => onOpenFolder(path), explorer: true };
      return null;
    };

    return {
      code: (mention) => projectLinkOf(projectPathOf(mention, root)) ?? outsideLinkOf(namedMentionOf(mention, root)),
      link: (href) => (projectLinkOf(projectLinkPathOf(href, root)) ?? outsideLinkOf(namedLinkMentionOf(href, root)))?.open ?? null,
      imagesOf: (eventId) =>
        shownAsThumbnails(tab?.byEvent.get(eventId) ?? []).map((path) => ({
          kind: path.kind,
          eventId,
          index: path.index,
          path: path.path,
          key: namedMentionKey(path, platform),
        })),
      keysIn: (text) => namedPathsOf(text, root).map((mention) => namedMentionKey(mention, platform)),
      media: (image) => medias.get(mediaId(terminalId, image.eventId, image.index)),
      requestMedia,
      reveal: onOpenFolder === null ? null : (image) => revealAt(image.eventId, image.index),
      onVideoPlaying,
    };
    // `version`: lo que cambia son los mapas de adentro, no su referencia.
  }, [connection, enabled, namedEnabled, terminalId, root, platform, onOpen, onOpenFolder, onVideoPlaying, medias, requestMedia, version]);
}
