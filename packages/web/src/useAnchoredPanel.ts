/**
 * Un panel que se abre desde un boton y flota encima de la pagina: el del reloj
 * del cuadro (`ScheduleMenu`) y el de lo programado con la pestana cerrada
 * (`ClosedScheduledMenu`), los dos de §6.39.
 *
 * Como el menu de elegir CLI (`AgentMenu`) y por lo mismo: quien lo usa lo
 * dibuja en `document.body` con un portal, para que nada lo recorte; `Escape` lo
 * cierra sin llegar al cuadro, donde interrumpiria al agente; un clic afuera o
 * el scroll lo cierran. Cambiar el tamano de la ventana no: lo vuelve a ubicar.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { menuPlacement, scrollClosesMenu } from './agent-ui.js';

export interface AnchoredPanel {
  panelRef: RefObject<HTMLDivElement>;
  /** true cuando ya esta en su lugar: antes no se le puede dar el foco. */
  placed: boolean;
  style: CSSProperties;
  /** Lo vuelve a ubicar: cambio lo que tiene adentro. */
  place: () => void;
}

/** `anchor`: el boton que lo abrio. De ahi sale la posicion, y ahi vuelve el foco al cerrar con `Escape`. */
export function useAnchoredPanel(anchor: HTMLElement, onClose: () => void): AnchoredPanel {
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const place = useCallback(() => {
    const element = panelRef.current;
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

  // Se mide antes de pintar, como el menu de CLIs: uno que aparece y salta se ve.
  useLayoutEffect(place, [place]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      anchor.focus();
    };
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && (panelRef.current?.contains(target) || anchor.contains(target))) return;
      onClose();
    };
    const onScroll = (event: Event): void => {
      if (scrollClosesMenu(event.target, anchor, panelRef.current)) onClose();
    };
    /*
      Un cambio de tamano lo vuelve a ubicar en vez de cerrarlo, como hace el de
      CLIs. En el telefono el del reloj se abre con el teclado en pantalla: tocar el
      reloj le saca el foco al cuadro, el teclado se va, la ventana crece y el
      reloj baja. Medido en el Chrome de un Android 15 (emulador): con el teclado
      la pagina mide 470 px de alto, y al tocar el reloj vuelve a 806 con el menu
      ya abierto. Cerrado con eso, el menu se iba solo apenas se abria.
    */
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
  }, [anchor, onClose, place]);

  return {
    panelRef,
    placed: position !== null,
    style: position === null ? { left: 0, top: 0, visibility: 'hidden' } : { left: `${position.left}px`, top: `${position.top}px` },
    place,
  };
}
