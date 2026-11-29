/**
 * En qué rama abrir la sesión nueva (29-11-2026, §6.38): el menú del `+` de la
 * barra de pestañas en un proyecto con ramas aparte que creó la app. Primero la
 * carpeta principal, después la de la pestaña activa y las demás
 * (`newSessionTargets`). Arranca resaltando la principal: `+` y `Enter` abren
 * ahí, que es lo que el usuario quería por defecto.
 *
 * Se arma como el de elegir CLI (`AgentMenu`) y por lo mismo: va en
 * `document.body` con un portal, para que la barra no lo recorte; `Escape` lo
 * cierra sin llegarle al cuadro, donde interrumpiría al agente; un clic afuera o
 * el scroll lo cierran. Un cambio de tamaño lo vuelve a ubicar, como el del
 * reloj: en el teléfono el teclado en pantalla se va justo al tocar el botón.
 *
 * Una carpeta con una pestaña en camino (§6.12.1) se ve apagada y se salta con
 * las flechas: abrir otra ahí sería el segundo clic que se quiso evitar.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { menuPlacement, menuStep, openBlockedTitle, scrollClosesMenu } from './agent-ui.js';
import { newSessionTargetHint, newSessionTargetLabel, type NewSessionChoice } from './worktree-ui.js';

interface BranchMenuProps {
  targets: readonly NewSessionChoice[];
  /** La primera línea, y lo que dice del menú el lector de pantalla. */
  title: string;
  /** El botón que lo abrió: de ahí sale la posición, y ahí vuelve el foco al cerrar con `Escape`. */
  anchor: HTMLElement;
  onPick: (target: NewSessionChoice) => void;
  onClose: () => void;
}

export function BranchMenu({ targets, title, anchor, onPick, onClose }: BranchMenuProps): JSX.Element {
  // Las que se pueden abrir, por su lugar en la lista: las flechas pasan sólo por ésas.
  const enabled = useMemo(() => targets.flatMap((target, index) => (target.blocked ? [] : [index])), [targets]);
  const [chosen, setChosen] = useState(() => enabled[0] ?? -1);
  // Si la lista cambió con el menú abierto (llegó la pestaña en camino), la resaltada sigue siendo una que abre.
  const active = enabled.includes(chosen) ? chosen : (enabled[0] ?? -1);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const place = useCallback(() => {
    const element = menuRef.current;
    if (element === null) return;
    const rect = anchor.getBoundingClientRect();
    const size = element.getBoundingClientRect();
    setPosition(
      menuPlacement(
        { left: rect.left, top: rect.top, bottom: rect.bottom },
        { width: size.width, height: size.height },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
  }, [anchor]);

  // Se mide antes de pintar: un menú que aparece en un lugar y salta a otro se ve.
  useLayoutEffect(place, [place]);

  useEffect(() => {
    if (active >= 0) itemRefs.current[active]?.focus();
  }, [active, position]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        anchor.focus();
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        if (enabled.length === 0) return;
        const from = Math.max(0, enabled.indexOf(active));
        setChosen(enabled[menuStep(from, event.key === 'ArrowDown' ? 1 : -1, enabled.length)] ?? -1);
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        const target = targets[active];
        if (target !== undefined && !target.blocked) onPick(target);
        return;
      }
      // Salir con Tab es irse del menú: se cierra y el foco sigue su camino.
      if (event.key === 'Tab') onClose();
    };

    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && (menuRef.current?.contains(target) || anchor.contains(target))) return;
      onClose();
    };

    const onScroll = (event: Event): void => {
      if (scrollClosesMenu(event.target, anchor, menuRef.current)) onClose();
    };

    const onResize = (): void => {
      if (anchor.isConnected) place();
      else onClose();
    };

    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [active, anchor, enabled, onClose, onPick, place, targets]);

  return createPortal(
    <div
      ref={menuRef}
      className="agent-menu branch-menu"
      role="menu"
      aria-label={title}
      style={
        position === null
          ? { left: 0, top: 0, visibility: 'hidden' }
          : { left: `${position.left}px`, top: `${position.top}px` }
      }
    >
      <div className="agent-menu-title">{title}</div>
      {targets.map((target, index) => {
        const hint = newSessionTargetHint(target);
        return (
          <button
            key={target.cwd}
            ref={(element) => {
              itemRefs.current[index] = element;
            }}
            className={`agent-menu-item${index === active ? ' agent-menu-item-active' : ''}`}
            role="menuitem"
            tabIndex={index === active ? 0 : -1}
            disabled={target.blocked}
            title={target.blocked ? openBlockedTitle() : target.cwd}
            onMouseEnter={() => {
              if (!target.blocked) setChosen(index);
            }}
            onClick={() => {
              if (!target.blocked) onPick(target);
            }}
          >
            <span className="agent-menu-label">{newSessionTargetLabel(target)}</span>
            {hint !== null && <span className="agent-menu-version">{hint}</span>}
          </button>
        );
      })}
    </div>,
    document.body,
  );
}
