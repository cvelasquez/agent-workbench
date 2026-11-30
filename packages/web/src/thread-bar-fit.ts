/**
 * Qué suelta la barra del hilo cuando no cabe en su columna (30-11-2026, §6.37).
 *
 * Hasta ese día lo decían cuatro anchos fijos del CSS, medidos cuando la fila
 * tenía menos botones. Con la flecha, la lupa, "Rama" y el narrador quedaron
 * cortos: con "Compactar" a la vista la fila se pintaba encima de la columna de
 * al lado (el usuario mandó la captura: 85 px, con la fila en 631). Cualquier
 * número vuelve a quedar corto con el botón siguiente o con un idioma más
 * largo, así que la fila se mide y prueba estos pasos, en orden, hasta que
 * cabe. La medida es de `useThreadBarFit.ts`.
 *
 * Cada paso es la lista entera de lo que se suelta: va en `data-fit`, y
 * `styles.css` tiene una regla por palabra. La palabra del contexto (o
 * "Compactar" en su lugar) y su número no se sueltan: el contexto es lo que se
 * ve siempre. Solo buscando, en el último paso, el cuadro toma su lugar.
 *
 * Puro y sin DOM, para que `check-narrow-layout.mjs` lo pueda importar.
 */

/** Lo que la fila puede soltar. */
export const THREAD_BAR_CUTS = [
  /** Las barritas más cortas: cede dibujo antes que palabras. */
  'short-bars',
  /** La ventana del plan que no es la prioritaria (`plan-meter.ts`). */
  'no-extra',
  /** La palabra de la ventana del plan que queda. */
  'no-plan-word',
  /** Y su barrita: queda `14 % · 2d 19h`. */
  'no-plan-bar',
  /** La barrita del contexto. */
  'no-context-bar',
  /** Los textos de "CLI" y "Rama": quedan sus iconos. */
  'no-tool-text',
  /** El medidor del plan entero. */
  'no-plan',
  /** Los botones de la barra. */
  'no-tools',
  /** El texto de un contexto sin medir, que termina en puntos suspensivos: el título lo dice entero. */
  'short-text',
  /** Los dos medidores, solo buscando. */
  'no-meters',
] as const;

export type ThreadBarCut = (typeof THREAD_BAR_CUTS)[number];

export type ThreadBarStep = readonly ThreadBarCut[];

/**
 * En la PC. Las barritas vuelven a su largo al irse la segunda ventana, que
 * libera mucho más lugar que ellas, y se acortan otra vez antes de que se vaya
 * una palabra.
 */
export const THREAD_BAR_STEPS: readonly ThreadBarStep[] = [
  [],
  ['short-bars'],
  ['no-extra'],
  ['no-extra', 'short-bars'],
  ['no-extra', 'short-bars', 'no-plan-word'],
  ['no-extra', 'short-bars', 'no-plan-word', 'no-plan-bar'],
  ['no-extra', 'no-plan-word', 'no-plan-bar', 'no-context-bar'],
  ['no-extra', 'no-plan-word', 'no-plan-bar', 'no-context-bar', 'no-tool-text'],
  ['no-plan', 'no-context-bar', 'no-tool-text'],
  ['no-plan', 'no-context-bar', 'no-tools'],
  ['no-plan', 'no-context-bar', 'no-tools', 'short-text'],
];

/**
 * Con el cuadro que abrió la lupa, que conserva un ancho que sirve: si ni así
 * alcanza, toma el lugar de los medidores, como en el teléfono.
 */
export const SEARCHING_THREAD_BAR_STEPS: readonly ThreadBarStep[] = [...THREAD_BAR_STEPS, ['no-meters', 'no-tools']];

/**
 * En el teléfono el contexto va solo con la flecha y la lupa, y el plan y los
 * botones tienen su propia línea (`threadBarLayout`): ahí no hay nada que ceder.
 */
export const NARROW_THREAD_BAR_STEPS: readonly ThreadBarStep[] = [
  [],
  ['short-bars'],
  ['no-context-bar'],
  ['no-context-bar', 'short-text'],
];

/** `searching`: el cuadro que abrió la lupa está a la vista. */
export function threadBarSteps(input: { narrow: boolean; searching: boolean }): readonly ThreadBarStep[] {
  if (input.narrow) return NARROW_THREAD_BAR_STEPS;
  return input.searching ? SEARCHING_THREAD_BAR_STEPS : THREAD_BAR_STEPS;
}

/** El primer paso con el que la fila cabe, o el último si ninguno alcanza. */
export function fitThreadBar(
  steps: readonly ThreadBarStep[],
  fits: (cuts: ThreadBarStep) => boolean,
): ThreadBarStep {
  let kept: ThreadBarStep = [];
  for (const cuts of steps) {
    kept = cuts;
    if (fits(cuts)) break;
  }
  return kept;
}
