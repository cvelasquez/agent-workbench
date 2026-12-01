/**
 * El `+` que abre una pestana, partido en dos cuando hay CLIs para elegir.
 *
 * Con **una** CLI instalada es exactamente el boton de siempre: misma clase,
 * mismo titulo, y abre sin nombrar ninguna —la decide el servidor—. Nada de lo
 * que sigue se dibuja.
 *
 * Con mas de una, el `+` abre directo con la CLI que corresponde a ese sitio
 * (la del ultimo trabajo en el proyecto, o la de por defecto: la regla de
 * `Alt+T`) y dice cual en su titulo; la flecha pegada abre el menu para elegir
 * otra. La alternativa —que el `+` abra siempre el menu— le cobra un clic mas a
 * cada pestana nueva de quien trabaja con una sola CLI solo por tener otra
 * instalada (M6 del hito 25).
 *
 * **Desde el 29-11-2026, con `targets`, pregunta antes en que rama** (§6.38):
 * el `+` abre el menu de ramas, y la CLI que se elija en la flecha pasa a ese
 * mismo menu. Desde el 30-11-2026, tambien el `+` de cada proyecto de la barra
 * lateral. Sin `targets` (un proyecto sin ramas aparte de la app) nada cambia.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentId, AgentInfo } from '@agent-workbench/shared';
import { AgentMenu } from './AgentMenu.js';
import { BranchMenu } from './BranchMenu.js';
import { t } from './i18n/index.js';
import type { NewSessionChoice } from './worktree-ui.js';

interface AgentSplitButtonProps {
  /** La clase del boton de siempre (`tab-new`, `icon-button`). La llevan las dos mitades. */
  className: string;
  /** Lo que dice el boton: `+`. */
  text: string;
  /** El titulo de siempre, para cuando no hay nada que elegir. */
  title: string;
  disabled: boolean;
  offerAgentChoice: boolean;
  agents: readonly AgentInfo[];
  /** Con que CLI abre el clic directo, y cual resalta el menu. */
  agent: AgentId | null;
  /** Sin `agent`, decide el servidor: es lo que pasa con una sola CLI. `cwd`, la carpeta elegida en el menu de ramas. */
  onOpen: (agent?: AgentId, cwd?: string) => void;
  /**
   * En que carpetas se puede abrir, con la principal primero
   * (`newSessionTargets`). Ausente o null: el boton de siempre.
   */
  targets?: readonly NewSessionChoice[] | null;
  /** `Alt+T` pidio el menu de ramas: lo abre este boton si esta a la vista, y avisa con `onTargetsShown`. */
  targetsRequested?: boolean;
  onTargetsShown?: () => void;
}

type OpenMenu =
  | { kind: 'agents' }
  /** `agent`: la que se eligio en la flecha, o la del clic directo. */
  | { kind: 'targets'; agent: AgentId | undefined; from: 'main' | 'arrow' };

export function AgentSplitButton({
  className,
  text,
  title,
  disabled,
  offerAgentChoice,
  agents,
  agent,
  onOpen,
  targets = null,
  targetsRequested = false,
  onTargetsShown,
}: AgentSplitButtonProps): JSX.Element {
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const mainRef = useRef<HTMLButtonElement | null>(null);
  const arrowRef = useRef<HTMLButtonElement | null>(null);
  const close = useCallback(() => setMenu(null), []);
  // La CLI del clic directo: con una sola, ninguna (decide el servidor).
  const directAgent = offerAgentChoice ? (agent ?? undefined) : undefined;

  const pickAgent = useCallback(
    (chosen: AgentId) => {
      if (targets === null) {
        setMenu(null);
        onOpen(chosen);
        return;
      }
      setMenu({ kind: 'targets', agent: chosen, from: 'arrow' });
    },
    [onOpen, targets],
  );

  const pickTarget = useCallback(
    (target: NewSessionChoice) => {
      const chosenAgent = menu?.kind === 'targets' ? menu.agent : directAgent;
      setMenu(null);
      onOpen(chosenAgent, target.cwd);
    },
    [directAgent, menu, onOpen],
  );

  const toggleTargets = (): void =>
    setMenu((current) => (current?.kind === 'targets' ? null : { kind: 'targets', agent: directAgent, from: 'main' }));

  // `Alt+T` en un proyecto con ramas: el menu, como el clic. Sin nada que elegir, solo se da por visto.
  useEffect(() => {
    if (!targetsRequested) return;
    if (targets !== null && !disabled) setMenu({ kind: 'targets', agent: directAgent, from: 'main' });
    onTargetsShown?.();
  }, [targetsRequested, targets, disabled, directAgent, onTargetsShown]);

  // Si el proyecto deja de tener ramas con el menu abierto, se cierra: lo que ofrecia ya no vale.
  useEffect(() => {
    if (targets === null && menu?.kind === 'targets') setMenu(null);
  }, [targets, menu]);

  const label = agents.find((info) => info.id === agent)?.label ?? null;
  const menuAgentLabel =
    menu?.kind === 'targets' && menu.agent !== undefined ? (agents.find((info) => info.id === menu.agent)?.label ?? null) : null;
  const branchMenuTitle =
    menuAgentLabel === null ? t('tabs.branchMenu.title') : t('tabs.branchMenu.titleWithAgent', { label: menuAgentLabel });
  const branchMenuAnchor = menu?.kind === 'targets' ? (menu.from === 'arrow' ? arrowRef.current : mainRef.current) : null;
  const branchMenu =
    menu?.kind === 'targets' && targets !== null && branchMenuAnchor !== null ? (
      <BranchMenu targets={targets} title={branchMenuTitle} anchor={branchMenuAnchor} onPick={pickTarget} onClose={close} />
    ) : null;

  if (!offerAgentChoice) {
    if (targets === null) {
      return (
        <button className={className} onClick={() => onOpen()} disabled={disabled} title={title}>
          {text}
        </button>
      );
    }
    return (
      <>
        <button
          ref={mainRef}
          className={className}
          onClick={toggleTargets}
          disabled={disabled}
          aria-haspopup="menu"
          aria-expanded={menu !== null}
          title={title}
        >
          {text}
        </button>
        {branchMenu}
      </>
    );
  }

  return (
    <span className="split-button">
      <button
        ref={mainRef}
        className={`${className} split-button-main`}
        onClick={() => (targets === null ? onOpen(agent ?? undefined) : toggleTargets())}
        disabled={disabled}
        {...(targets === null ? {} : { 'aria-haspopup': 'menu' as const, 'aria-expanded': menu?.kind === 'targets' })}
        title={label === null ? title : t('agentMenu.titleWithAgent', { title, label })}
      >
        {text}
      </button>
      <button
        ref={arrowRef}
        className={`${className} split-button-arrow`}
        onClick={() => setMenu((current) => (current === null ? { kind: 'agents' } : null))}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={menu?.kind === 'agents' || (menu?.kind === 'targets' && menu.from === 'arrow')}
        title={t('agentMenu.chooseTitle')}
      >
        ▾
      </button>
      {menu?.kind === 'agents' && arrowRef.current !== null && (
        <AgentMenu
          agents={agents}
          preselected={agent}
          anchor={arrowRef.current}
          onPick={pickAgent}
          onClose={close}
        />
      )}
      {branchMenu}
    </span>
  );
}
