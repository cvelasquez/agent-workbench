/**
 * Si el documento que se ve sigue al dia con el disco (Hito 65, §6.31). Puro.
 *
 * Pedido del usuario: lees un plan o un archivo mientras el agente lo
 * reescribe, y el visor seguia mostrando lo de cuando lo abriste, sin ninguna
 * senal. Ahora el visor pregunta cada 5 s por el documento que se ve
 * (`docs.check`), y esto decide que se muestra. **Avisa, no recarga solo**:
 * puedes estar a mitad de una linea, y que el texto se mueva solo pierde donde
 * estabas.
 *
 *  - `current`: al dia, o todavia no se pregunto. Sin nada.
 *  - `changed`: cambio. El aviso, con "Ver la version nueva" y "Seguir con esta".
 *  - `older`: cambio y se eligio seguir con esta. Una marca chica al lado de ⟳,
 *    "version anterior", que recarga. Si vuelve a cambiar, vuelve el aviso.
 *  - `gone`: ya no esta en el disco. El aviso, con "Cerrar" y "Seguir con esta".
 *  - `goneKept`: ya no esta y se eligio seguir con esta. Una marca chica.
 *
 * Mientras se edita no hay aviso (§6.36: "no hay consulta mientras se edita").
 *
 * La version de una pagina web cuenta tambien sus CSS, sus imagenes y lo demas
 * que usa (§6.4.2). En Codigo se ve solo el archivo: ahi un CSS que cambio no es
 * un cambio (`ownOnly`).
 */

import { ownVersion, type DocCheckResult } from '@agent-workbench/shared';

/** Cada cuanto pregunta el visor, con la ventana enfocada. */
export const DOC_CHECK_INTERVAL_MS = 5_000;

/** Lo que dijo el servidor del disco; `unknown` no cambia nada y no se guarda. */
export type DiskState = Exclude<DocCheckResult, { state: 'unknown' }>;

export type DocFreshness = 'current' | 'changed' | 'older' | 'gone' | 'goneKept';

function sameDisk(a: DiskState | undefined, b: DiskState | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.state === 'gone' || b.state === 'gone') return a.state === b.state;
  return a.version === b.version;
}

/** De lo que hay en el disco, solo el archivo que se ve. */
function onlyOwn(disk: DiskState | undefined): DiskState | undefined {
  return disk?.state === 'version' ? { state: 'version', version: ownVersion(disk.version) } : disk;
}

/**
 * Que se muestra. `shown`: la version de lo que se ve (undefined: no trajo, y
 * no se pregunta). `disk`: lo ultimo que dijo el servidor desde que llego.
 * `kept`: lo del disco que se descarto con "Seguir con esta". `ownOnly`: se ve
 * el codigo de una pagina web, y sus otros archivos no cuentan.
 */
export function docFreshness(
  shown: string | undefined,
  disk: DiskState | undefined,
  kept: DiskState | undefined,
  editing: boolean,
  ownOnly = false,
): DocFreshness {
  if (editing || shown === undefined || disk === undefined) return 'current';
  if (ownOnly) return docFreshness(ownVersion(shown), onlyOwn(disk), onlyOwn(kept), false);
  if (disk.state === 'gone') return kept?.state === 'gone' ? 'goneKept' : 'gone';
  if (disk.version === shown) return 'current';
  return sameDisk(kept, disk) ? 'older' : 'changed';
}

/**
 * Lo que queda guardado despues de una respuesta: `unknown` no cambia nada, y
 * la misma respuesta devuelve lo mismo (asi no se vuelve a dibujar).
 */
export function nextDisk(previous: DiskState | undefined, result: DocCheckResult): DiskState | undefined {
  if (result.state === 'unknown') return previous;
  return sameDisk(previous, result) ? previous : result;
}
