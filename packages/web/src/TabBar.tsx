/**
 * Barra de pestanas: reordenar arrastrando, renombrar con doble clic, cerrar.
 *
 * La etiqueta que se muestra cuando el usuario no puso ninguna sale del `cwd`,
 * porque es lo que distingue una pestana de otra de un vistazo.
 *
 * Desde el hito 18 la barra **no se desplaza**: las pestanas se encogen hasta
 * un minimo, como en Firefox. Una barra con scroll esconde pestanas, y esconder
 * es justo lo que uno no quiere cuando tiene muchas. A cambio, con la etiqueta
 * recortada hace falta otra forma de reconocerlas: cada una lleva un subrayado
 * del **color de su proyecto** (`project-color.ts`), que sale de un hash del
 * `cwd` y por lo tanto no se configura ni se guarda.
 *
 * **El punto dice que esta haciendo el agente**, no solo si el proceso vive.
 * Trabajando late, parado es un punto lleno, esperando una respuesta es un
 * signo de admiracion. El dato sale del archivo que la CLI mantiene por
 * proceso (CLAUDE.md 4.13) — no se mira la pantalla de la terminal, que es la
 * heuristica sobre texto con secuencias de escape que este proyecto ya
 * descarto dos veces.
 */

import React, { useEffect, useRef, useState } from 'react';
import type {
  AgentId,
  AgentInfo,
  ScheduledMessage,
  StatusLineSetupInfo,
  TerminalActivity,
  TerminalDescriptor,
  TerminalId,
} from '@agent-workbench/shared';
import { AgentBadge } from './AgentBadge.js';
import { ScheduledClock } from './ScheduledClock.js';
import { NarratorTabBadge } from './NarratorControls.js';
import type { NarratorState } from './useNarrator.js';
import { scheduledTabLine } from './scheduled-ui.js';
import { AgentSplitButton } from './AgentSplitButton.js';
import {
  pendingTabPlacements,
  restingDotTitle,
  tabBadgeVisible,
  type PendingOpen,
  type PendingTabPlacement,
} from './agent-ui.js';
import { t } from './i18n/index.js';
import { folderLabel } from './help-ui.js';
import { projectColor } from './project-color.js';
import { tabBranch, tabBranchTooltip, tabColorCwd, type NewSessionChoice } from './worktree-ui.js';

interface TabBarProps {
  terminals: TerminalDescriptor[];
  activeTerminalId: TerminalId | null;
  /** Que esta haciendo la CLI de cada pestana. Sin entrada = sin proceso. */
  activity: ReadonlyMap<TerminalId, TerminalActivity>;
  /**
   * Las que pulsan ahora: su agente acaba de terminar o de frenarse a esperar
   * (§6.20). Se pintan como la activa, en dos destellos, para ver cual fue.
   */
  attention?: ReadonlySet<TerminalId>;
  /** El narrador (hito 57, §6.40): el parlante de la pestana narrada, que calla. */
  narrator?: NarratorState;
  canOpen: boolean;
  onSelect: (terminalId: TerminalId) => void;
  onClose: (terminalId: TerminalId) => void;
  onRename: (terminalId: TerminalId, label: string) => void;
  onReorder: (terminalIds: TerminalId[]) => void;
  /** Sin `agent` decide el servidor: con una sola CLI es lo de siempre. `cwd`, la rama elegida en el menú. */
  onNew: (agent?: AgentId, cwd?: string) => void;
  /**
   * 29-11-2026: en un proyecto con ramas aparte de la app, en qué carpetas
   * ofrece abrir el `+` (§6.38). null: abre directo, como siempre.
   */
  newTabTargets?: readonly NewSessionChoice[] | null;
  /** `Alt+T` pidió el menú de ramas. */
  branchMenuRequested?: boolean;
  onBranchMenuShown?: () => void;
  /** Las CLIs anunciadas, para el menu y el titulo de las insignias. */
  agents: readonly AgentInfo[];
  /** Mas de una instalada: insignias y boton partido. */
  offerAgentChoice: boolean;
  /** Con que CLI abre el `+` (`tabBarAgent`). Solo cuenta con `offerAgentChoice`. */
  newTabAgent: AgentId | null;
  /** Hito 31: las pedidas que el servidor todavia no confirmo. */
  pendingOpens: readonly PendingOpen[];
  /** El del `hello`. Decide donde cae cada provisional, como en el servidor. */
  platform: string;
  /** El titulo del `+` mientras ese proyecto tiene una pestana en camino. */
  newTabBlockedTitle: string | null;
  /**
   * El titulo de la sesion de cada pestana, segun el indice. Va en el tooltip,
   * al lado del `cwd`: la etiqueta recortada no dice de que conversacion se
   * trata. Sin entrada —una consola, una sesion sin titulo todavia— no se pone.
   */
  sessionTitles: ReadonlyMap<TerminalId, string>;
  /** Lo programado de cada pestana (hito 51): un reloj chico en la etiqueta, y su linea en el titulo. */
  scheduled?: ReadonlyMap<TerminalId, ScheduledMessage[]>;
}

/**
 * El tooltip de una pestana: el `cwd`, el titulo de la sesion si tiene, y en la
 * segunda linea en que estado esta su CLI.
 */
export function tabTooltip(
  cwd: string,
  sessionTitle: string | undefined,
  stateText: string,
  /** Hito 48: la rama de la pestana y de que proyecto es, si esta en uno de git. */
  branchLine: string | null = null,
): string {
  const head = sessionTitle === undefined || sessionTitle.length === 0 ? cwd : `${cwd} — ${sessionTitle}`;
  return branchLine === null ? `${head}\n${stateText}` : `${head}\n${branchLine}\n${stateText}`;
}

/**
 * La linea del medio del tooltip: la rama (hito 48) y, en una pestana de
 * revision (hito 49), que arranco para revisar. null sin ninguna de las dos.
 */
export function tabExtraLine(terminal: Pick<TerminalDescriptor, 'worktree' | 'review'>, branch: string | null): string | null {
  const lines = [tabBranchTooltip(terminal, branch), terminal.review ? t('worktree.tab.reviewTitle') : null].filter(
    (line): line is string => line !== null,
  );
  return lines.length === 0 ? null : lines.join('\n');
}

/**
 * Una pestana pedida que el servidor todavia no confirmo (hito 31).
 *
 * Existe porque `terminal.opened` no llega hasta que la pty esta viva, y eso
 * puede tardar segundos: sin ninguna senal, el clic no contestaba nada y el
 * segundo parecia el primero. Se dibuja **en el sitio donde va a caer**
 * (`pendingTabPlacements`), asi que la de verdad la reemplaza sin saltar.
 *
 * No se puede cerrar, arrastrar ni activar: todavia no tiene `terminalId`.
 * El indicador se dibuja a codigo, como el punto de estado de al lado, y con
 * `prefers-reduced-motion` deja de moverse.
 */
function PendingTab({ placement }: { placement: PendingTabPlacement }): JSX.Element {
  return (
    <div
      className="tab tab-pending"
      aria-busy="true"
      title={`${placement.pending.cwd}\n${t('tabs.state.opening')}`}
      style={{ '--tab-project-color': projectColor(placement.pending.cwd) } as React.CSSProperties}
    >
      <span className="tab-opening" aria-label={t('tabs.aria.opening')}>
        <i />
      </span>
      <span className="tab-label">{placement.label}</span>
    </div>
  );
}

/**
 * El punto de estado de una pestana.
 *
 * Seis estados y ninguno es decorativo:
 *
 * | Estado | Que se ve |
 * |---|---|
 * | trabajando | tres puntitos que laten |
 * | parado | punto lleno |
 * | esperando una respuesta | `!` |
 * | dormida | punto hueco |
 * | terminada | punto apagado |
 * | la CLI no publica su estado | punto lleno, y el titulo lo dice |
 *
 * Se dibuja a codigo y no con un gif: sigue el tema claro y oscuro, se ve
 * nitido en cualquier pantalla y no mete un binario en el repositorio. Con
 * `prefers-reduced-motion` deja de latir y queda como el de "parado" — una cosa
 * que se mueve sola en la barra es exactamente lo que esa preferencia evita.
 */
export function TabStatus({
  terminal,
  activity,
  statusLine,
}: {
  terminal: TerminalDescriptor;
  activity: TerminalActivity | undefined;
  /** La status line opcional de la CLI de la pestana, o null si no tiene (hito 27). */
  statusLine: StatusLineSetupInfo | null;
}): JSX.Element {
  if (!terminal.alive) {
    const dormida = terminal.sleeping;
    return (
      <span
        className={`tab-dot${dormida ? ' tab-dot-sleeping' : ' tab-dot-dead'}`}
        title={dormida ? t('tabs.dot.sleeping') : t('tabs.dot.exited')}
      />
    );
  }

  if (activity === 'waiting') {
    return (
      <span className="tab-bang" title={t('tabs.dot.waiting')}>
        !
      </span>
    );
  }

  if (activity === 'busy') {
    return (
      <span className="tab-working" title={t('tabs.dot.busy')} aria-label={t('tabs.aria.working')}>
        <i />
        <i />
        <i />
      </span>
    );
  }

  // Tambien el de una CLI que no publica su estado (`unknown`): un punto liso,
  // que no afirma ni que trabaja ni que esta libre, y el titulo dice por que.
  return <span className="tab-dot" title={restingDotTitle(activity, statusLine)} />;
}

export function defaultTabLabel(terminal: TerminalDescriptor): string {
  if (terminal.label.length > 0) return terminal.label;
  // En una rama aparte, el nombre del proyecto: la rama ya va en su etiqueta (hito 48).
  const base = terminal.worktree?.linked === true ? terminal.worktree.mainCwd : terminal.cwd;
  // Hito 66: la carpeta de ayuda, con su nombre en el idioma de la ventana (E8).
  const folder = folderLabel(base);
  return terminal.resumed ? `${folder} ↩` : folder;
}

/** La segunda línea del título de una pestaña: en qué estado está su CLI. */
function tabStateText(terminal: TerminalDescriptor): string {
  if (terminal.alive) return t('tabs.state.alive');
  if (terminal.sleeping) return t('tabs.state.sleeping');
  return t('tabs.state.exited', { code: terminal.exitCode ?? '?' });
}

export function TabBar({
  terminals,
  activeTerminalId,
  activity,
  attention,
  narrator,
  canOpen,
  onSelect,
  onClose,
  onRename,
  onReorder,
  onNew,
  newTabTargets = null,
  branchMenuRequested = false,
  onBranchMenuShown,
  agents,
  offerAgentChoice,
  newTabAgent,
  pendingOpens,
  platform,
  newTabBlockedTitle,
  sessionTitles,
  scheduled,
}: TabBarProps): JSX.Element {
  const [editingId, setEditingId] = useState<TerminalId | null>(null);
  const [draftLabel, setDraftLabel] = useState('');
  const [dragId, setDragId] = useState<TerminalId | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (editingId !== null) inputRef.current?.select();
  }, [editingId]);

  const startEditing = (terminal: TerminalDescriptor): void => {
    setEditingId(terminal.terminalId);
    setDraftLabel(terminal.label.length > 0 ? terminal.label : defaultTabLabel(terminal));
  };

  const commitEditing = (): void => {
    if (editingId !== null) onRename(editingId, draftLabel.trim());
    setEditingId(null);
  };

  const handleDrop = (targetId: TerminalId): void => {
    if (dragId === null || dragId === targetId) return;
    const ids = terminals.map((terminal) => terminal.terminalId);
    const from = ids.indexOf(dragId);
    const to = ids.indexOf(targetId);
    if (from === -1 || to === -1) return;
    ids.splice(to, 0, ...ids.splice(from, 1));
    onReorder(ids);
    setDragId(null);
  };

  /*
    Las provisionales se reparten por indice sobre la lista de verdad, con la
    misma regla con la que el servidor va a insertar la pestana (CLAUDE.md 6.8).
    `byIndex` agrupa las que caen en el mismo sitio para dibujarlas antes de la
    pestana que ocupa ese indice — y las que van al final, despues de todas.
  */
  const placements = pendingTabPlacements(terminals, pendingOpens, platform);
  const byIndex = new Map<number, PendingTabPlacement[]>();
  for (const placement of placements) {
    const bucket = byIndex.get(placement.index);
    if (bucket === undefined) byIndex.set(placement.index, [placement]);
    else bucket.push(placement);
  }
  const pendingAt = (index: number): JSX.Element[] =>
    (byIndex.get(index) ?? []).map((placement) => (
      <PendingTab key={`pending:${placement.pending.requestId}`} placement={placement} />
    ));

  return (
    <div className="tab-bar">
      {terminals.map((terminal, position) => {
        const isActive = terminal.terminalId === activeTerminalId;
        const isEditing = terminal.terminalId === editingId;
        const branch = tabBranch(terminal, terminals, platform);
        const ownScheduled = scheduled?.get(terminal.terminalId) ?? [];
        const scheduledLine = scheduledTabLine(ownScheduled);
        const extraLine = [tabExtraLine(terminal, branch), scheduledLine].filter((line): line is string => line !== null);

        return (
          <React.Fragment key={terminal.terminalId}>
          {pendingAt(position)}
          <div
            className={`tab${isActive ? ' tab-active' : ''}${terminal.alive || terminal.sleeping ? '' : ' tab-dead'}${attention?.has(terminal.terminalId) === true ? ' tab-attention' : ''}`}
            draggable={!isEditing}
            onDragStart={() => setDragId(terminal.terminalId)}
            onDragOver={(event) => event.preventDefault()}
            onDrop={() => handleDrop(terminal.terminalId)}
            onDragEnd={() => setDragId(null)}
            onClick={() => onSelect(terminal.terminalId)}
            onDoubleClick={() => startEditing(terminal)}
            title={tabTooltip(
              terminal.cwd,
              sessionTitles.get(terminal.terminalId),
              tabStateText(terminal),
              extraLine.length === 0 ? null : extraLine.join('\n'),
            )}
            style={{ '--tab-project-color': projectColor(tabColorCwd(terminal)) } as React.CSSProperties}
          >
            {isEditing ? (
              <input
                ref={inputRef}
                className="tab-input"
                value={draftLabel}
                onChange={(event) => setDraftLabel(event.target.value)}
                onBlur={commitEditing}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') commitEditing();
                  if (event.key === 'Escape') setEditingId(null);
                  event.stopPropagation();
                }}
                onClick={(event) => event.stopPropagation()}
              />
            ) : (
              <>
                <TabStatus
                  terminal={terminal}
                  activity={activity.get(terminal.terminalId)}
                  statusLine={agents.find((agent) => agent.id === terminal.agent)?.statusLine ?? null}
                />
                <span className="tab-label">
                  {/* Adentro de la etiqueta: se recorta con ella y no sube el minimo de 44 px. */}
                  {terminal.agent !== null && tabBadgeVisible(offerAgentChoice, terminal.agent) && (
                    <AgentBadge agent={terminal.agent} agents={agents} />
                  )}
                  {terminal.review && <span className="tab-review">{t('worktree.tab.review')}</span>}
                  {branch !== null && <span className="tab-branch">{branch}</span>}
                  {/* Hito 51: lo programado, con su linea en el titulo de la pestana. */}
                  {ownScheduled.length > 0 && <ScheduledClock messages={ownScheduled} />}
                  {narrator !== undefined && <NarratorTabBadge narrator={narrator} terminalId={terminal.terminalId} interactive />}
                  {defaultTabLabel(terminal)}
                </span>
                <button
                  className="tab-close"
                  onClick={(event) => {
                    event.stopPropagation();
                    onClose(terminal.terminalId);
                  }}
                  title={t('tabs.close')}
                >
                  ×
                </button>
              </>
            )}
          </div>
          </React.Fragment>
        );
      })}
      {pendingAt(terminals.length)}

      <AgentSplitButton
        className="tab-new"
        text="+"
        title={newTabBlockedTitle ?? t('tabs.new')}
        disabled={!canOpen || newTabBlockedTitle !== null}
        offerAgentChoice={offerAgentChoice}
        agents={agents}
        agent={newTabAgent}
        onOpen={onNew}
        targets={newTabTargets}
        targetsRequested={branchMenuRequested}
        onTargetsShown={onBranchMenuShown}
      />
    </div>
  );
}
