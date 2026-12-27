/**
 * Los modelos de Antigravity CLI: lo que imprime `agy models` y como se ofrece.
 *
 * Cada renglon es un modelo **con** su nivel de esfuerzo (`gemini-helium-low`,
 * una tabulacion y `Gemini Helium (Low)`): con una cuenta de Google AI Pro son 23
 * de 8 modelos (1.6.4, §12.23). Aca se juntan por modelo, con el esfuerzo aparte,
 * que es tambien como los muestra el selector de la CLI.
 *
 * Puro. La lista de la cuenta la pide `model-list.ts`; la de aca es la que se
 * ofrece hasta tenerla, y si no se puede tener.
 */

import { EFFORT_OPTIONS, type EffortOption, type ModelOption } from '@agent-workbench/shared';
import { splitModelLabel } from './model-label.js';

/** Un renglon de `agy models`. */
export interface ModelRow {
  /** Lo que acepta `/model`, con el esfuerzo si el modelo tiene niveles. */
  slug: string;
  /** Como lo nombra la CLI en todo lo demas: su configuracion, el historial y la status line. */
  label: string;
}

/** Un nombre que se puede escribir en un comando. No empieza con un guion: seria una opcion. */
const SLUG = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
/** Una etiqueta que se puede mostrar. */
const LABEL = /^[^\p{Cc}]{1,120}$/u;

/** Los modelos que imprimio `agy models`, o null si no hay ninguno: un error tambien sale por ahi. */
export function parseModelList(output: string): ModelRow[] | null {
  const rows = new Map<string, ModelRow>();
  for (const line of output.split(/\r?\n/)) {
    const [slug = '', label = ''] = line.split('\t').map((part) => part.trim());
    if (SLUG.test(slug) && LABEL.test(label) && !rows.has(slug)) rows.set(slug, { slug, label });
  }
  return rows.size === 0 ? null : [...rows.values()];
}

/** Los niveles que se conocen, del mas bajo al mas alto. */
const LEVELS: readonly string[] = EFFORT_OPTIONS.map((option) => option.value);

/** El nombre del modelo en cada nivel: el suyo, o el mas cercano que tenga, primero hacia abajo. */
function valuesByLevel(slugs: ReadonlyMap<string, string>): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [index, level] of LEVELS.entries()) {
    const nearest = [...LEVELS.slice(0, index + 1).reverse(), ...LEVELS.slice(index + 1)].find((each) => slugs.has(each));
    const slug = nearest === undefined ? undefined : slugs.get(nearest);
    if (slug !== undefined) values[level] = slug;
  }
  return values;
}

/**
 * Las opciones del combo: una por modelo, en el orden en que aparecen.
 *
 * La familia es la etiqueta sin el nivel, que es lo que comparten todos sus
 * renglones. `Orchestrator (Neon)` no tiene niveles: el parentesis es parte del
 * nombre, y ese modelo no ofrece esfuerzo.
 */
export function modelOptionsOf(rows: readonly ModelRow[]): ModelOption[] {
  const models = new Map<string, { first: string; slugs: Map<string, string> }>();
  for (const { slug, label } of rows) {
    const { model, effort } = splitModelLabel(label);
    const known = models.get(model) ?? { first: slug, slugs: new Map<string, string>() };
    models.set(model, known);
    if (effort !== null && !known.slugs.has(effort)) known.slugs.set(effort, slug);
  }
  return [...models].map(([name, { first, slugs }]) => ({
    value: slugs.get('medium') ?? first,
    label: name,
    family: name,
    long: false,
    // La da la status line, no el nombre.
    window: null,
    supportedEfforts: LEVELS.filter((level) => slugs.has(level)),
    ...(slugs.size > 0 ? { valueByEffort: valuesByLevel(slugs) } : {}),
    quotaGroup: quotaGroupOfModel(first),
  }));
}

/** Los niveles que tiene alguno de los modelos, o null si ninguno: ahi no hay combo de esfuerzo. */
export function effortOptionsOf(models: readonly ModelOption[]): EffortOption[] | null {
  const levels = EFFORT_OPTIONS.filter(({ value }) => models.some((model) => model.supportedEfforts?.includes(value)));
  return levels.length === 0 ? null : levels;
}

/*
  Las dos cuotas de la cuenta, medidas con la 1.6.4 (§12.23): `agy usage` las
  llama "Gemini Models" y "Claude and GPT models", y la status line, `gemini-*` y
  `3p-*`. Cada modelo gasta de la suya.
*/
const GEMINI_QUOTA = 'Gemini';
const OTHERS_QUOTA = 'Claude / GPT';

function quotaGroupOfModel(slug: string): string {
  return /^gemini-/i.test(slug) ? GEMINI_QUOTA : OTHERS_QUOTA;
}

/** La cuota de una ventana del plan, por su nombre (`gemini-5h`). Una que no se conoce queda aparte, con el suyo. */
export function quotaGroupOfWindow(id: string): string | undefined {
  const name = /^(.+)-[^-]+$/.exec(id)?.[1];
  if (name === 'gemini') return GEMINI_QUOTA;
  return name === '3p' ? OTHERS_QUOTA : name;
}

const row = (slug: string, label: string): ModelRow => ({ slug, label });

/**
 * La lista de la 1.6.4 con una cuenta de Google AI Pro, el 26-12-2026.
 *
 * Es la de una cuenta en una fecha: la 1.6.1, seis dias antes, daba 8 renglones
 * (Helium y Hydrogen). Elegir uno que la cuenta no tiene da `Invalid model "…"
 * (available: …)` sin cambiar nada.
 */
const KNOWN_MODELS: readonly ModelRow[] = [
  row('gemini-4-neon-high', 'Gemini Neon (High)'),
  row('gemini-4-neon-xhigh', 'Gemini Neon (XHigh)'),
  row('gemini-4-neon-medium', 'Gemini Neon (Medium)'),
  row('gemini-4-neon-low', 'Gemini Neon (Low)'),
  row('gemini-4-carbon-medium', 'Gemini Carbon (Medium)'),
  row('gemini-4-carbon-high', 'Gemini Carbon (High)'),
  row('gemini-4-carbon-low', 'Gemini Carbon (Low)'),
  row('gemini-helium-high', 'Gemini Helium (High)'),
  row('gemini-helium-xhigh', 'Gemini Helium (XHigh)'),
  row('gemini-helium-medium', 'Gemini Helium (Medium)'),
  row('gemini-helium-low', 'Gemini Helium (Low)'),
  row('gemini-4-hydrogen-high', 'Gemini Hydrogen (High)'),
  row('gemini-4-hydrogen-xhigh', 'Gemini Hydrogen (XHigh)'),
  row('gemini-4-hydrogen-medium', 'Gemini Hydrogen (Medium)'),
  row('gemini-4-hydrogen-low', 'Gemini Hydrogen (Low)'),
  row('gemini-pro-orchestrator-neon', 'Orchestrator (Neon)'),
  row('gemini-pro-orchestrator', 'Orchestrator (Carbon)'),
  row('claude-opus-5-5-low', 'Claude Opus 5.5 (Low)'),
  row('claude-opus-5-5-medium', 'Claude Opus 5.5 (Medium)'),
  row('claude-opus-5-5-high', 'Claude Opus 5.5 (High)'),
  row('claude-sonnet-5-5-low', 'Claude Sonnet 5.5 (Low)'),
  row('claude-sonnet-5-5-medium', 'Claude Sonnet 5.5 (Medium)'),
  row('claude-sonnet-5-5-high', 'Claude Sonnet 5.5 (High)'),
];

/**
 * Los modelos que se ofrecen mientras no se tenga la lista de la cuenta. Dos
 * avisos sobre los comandos: `/model` y `/effort` **guardan** lo elegido como
 * predeterminado de la CLI, y con la 1.6.3 y las anteriores `/model` pide el
 * nombre con el nivel, que por eso va siempre.
 */
export const ANTIGRAVITY_MODEL_OPTIONS: readonly ModelOption[] = modelOptionsOf(KNOWN_MODELS);

/** Lo que acepta `/effort` en alguno de ellos. `max`, que `--help` tambien anuncia, lo rechazan todos (1.6.4). */
export const ANTIGRAVITY_EFFORT_OPTIONS: readonly EffortOption[] | null = effortOptionsOf(ANTIGRAVITY_MODEL_OPTIONS);
