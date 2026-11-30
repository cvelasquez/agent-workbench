/**
 * Mide la barra del hilo y le pone lo que tiene que soltar para caber en su
 * columna (`thread-bar-fit.ts`, §6.37).
 *
 * Lo escribe en el `data-fit` de la fila y no en el estado de React: no hay nada
 * que volver a dibujar, y así no existe el ida y vuelta que dejó la ventana en
 * negro al arrastrar el divisor (§6.22.1). El ancho de la fila es el de su
 * columna, no el de su contenido, así que soltar algo no cambia lo que se mide.
 *
 * Se vuelve a medir cuando cambia el ancho de la fila o lo que tiene adentro: un
 * número, el idioma, un botón que aparece. Los atributos no se miran, y
 * `data-fit` es uno: si se miraran, cada medida pediría otra.
 */

import { useLayoutEffect, type RefObject } from 'react';
import { fitThreadBar, threadBarSteps } from './thread-bar-fit.js';

/** Lo que se perdona al comparar bordes: los anchos de los textos no son enteros. */
const SLACK_PX = 0.5;

/** Si todo lo que se ve en la fila queda adentro de ella. */
function rowFits(row: HTMLElement): boolean {
  const content = document.createRange();
  content.selectNodeContents(row);
  const edge = row.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(row).paddingRight);
  if (content.getBoundingClientRect().right > edge + SLACK_PX) return false;
  /*
    En el teléfono el contexto va alineado a la derecha de su caja, y lo que no
    cabe se sale por la izquierda, encima de la lupa. En la PC esa caja no existe
    para el diseño (`display: contents`) y mide cero, así que esto no cuenta.
  */
  const box = row.querySelector('.thread-meters');
  const meter = box?.lastElementChild ?? null;
  if (box === null || meter === null || box.getClientRects().length === 0) return true;
  return meter.getBoundingClientRect().left >= box.getBoundingClientRect().left - SLACK_PX;
}

/** `searching`: el cuadro que abrió la lupa está a la vista. */
export function useThreadBarFit(rowRef: RefObject<HTMLElement>, view: { narrow: boolean; searching: boolean }): void {
  const { narrow, searching } = view;
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (row === null) return;
    const steps = threadBarSteps({ narrow, searching });
    const fit = (): void => {
      fitThreadBar(steps, (cuts) => {
        row.dataset.fit = cuts.join(' ');
        return rowFits(row);
      });
    };
    fit();
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    sizes?.observe(row);
    const changes = new MutationObserver(fit);
    changes.observe(row, { subtree: true, childList: true, characterData: true });
    return () => {
      sizes?.disconnect();
      changes.disconnect();
      delete row.dataset.fit;
    };
  }, [rowRef, narrow, searching]);
}
