/**
 * Marca las pestañas angostas de la barra (`close-tab.ts`, §6.8.2): en ellas la ×
 * sólo se ve en la activa, y pregunta antes de cerrar.
 *
 * Va en un atributo de la pestaña y no en el estado de React, como el `data-fit`
 * de la barra del hilo (§6.37): no hay nada que volver a dibujar. Esconder la × no
 * cambia el ancho de ninguna, así que la marca no puede ir y venir.
 */

import { useLayoutEffect, type RefObject } from 'react';
import { isNarrowTab } from './close-tab.js';

/** `tabs`: sus ids, en orden. Al abrir, cerrar o mover una hay otras que medir. */
export function useNarrowTabs(barRef: RefObject<HTMLElement>, tabs: string): void {
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (bar === null) return;
    const elements = [...bar.querySelectorAll<HTMLElement>('.tab')];
    const mark = (): void => {
      const widths = elements.map((tab) => tab.offsetWidth);
      elements.forEach((tab, index) => tab.toggleAttribute('data-narrow', isNarrowTab(widths[index] ?? 0)));
    };
    mark();
    if (typeof ResizeObserver === 'undefined') return;
    const sizes = new ResizeObserver(mark);
    for (const tab of elements) sizes.observe(tab);
    return () => sizes.disconnect();
  }, [barRef, tabs]);
}
