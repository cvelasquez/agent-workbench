/**
 * Copia la documentacion de la ayuda (Hito 66, §6.41) a la carpeta que se le
 * pasa, con la forma que lee el servidor instalado (`packagedHelpSources`). La
 * corre `scripts/build-npm.mjs` con tsx: la lista de archivos es una sola, la
 * de `repoHelpSources`, y el paquete no puede llevar otra.
 *
 *   node --import tsx scripts/stage-help.mjs <carpeta>
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageHelpSources } from '../src/help-project.ts';

const outDir = process.argv[2];
if (outDir === undefined || outDir.length === 0) {
  console.error('Usage: node --import tsx scripts/stage-help.mjs <folder>');
  process.exit(1);
}
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const count = await stageHelpSources(repoRoot, path.resolve(outDir));
console.log(`  Help: ${count} files in ${outDir}`);
