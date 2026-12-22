/**
 * La pregunta de la conversacion principal, con la CLI abierta.
 *
 * Las pestanas de la demo vuelven dormidas, y una pregunta de antes de abrir la
 * CLI no se contesta (§5.5.3): la tarjeta salia apagada, con "Can't answer
 * without the CLI open" debajo, y era lo primero que se veia en el recorrido del
 * README y en la portada de la web (22-12-2026).
 *
 * Aca pasa en el orden de verdad: la pregunta sale del historial antes de abrir
 * la pagina, se abre la CLI (la simulada) y recien ahi llega, junto con el estado
 * que la CLI escribe mientras espera. No la contesta nadie: la CLI simulada es
 * una consola.
 */
import { readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ASK = '"name":"AskUserQuestion"';

/**
 * Saca la pregunta del final del historial de la pestana principal. Va antes de
 * abrir la pagina, que si no ya la leyo.
 *
 * @returns {{ askNow: (page: import('playwright').Page) => Promise<void> }}
 */
export function holdMainQuestion(demo) {
  const tab = demo.tabs[0];
  const claudeDir = path.join(demo.home, '.claude');
  const file = path.join(claudeDir, 'projects', tab.cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${tab.sessionId}.jsonl`);
  const written = statSync(file).mtime;
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
  const at = lines.findLastIndex((line) => line.includes(ASK));
  if (at === -1) throw new Error("The demo's main conversation no longer ends with a question: update scripts/demo/live-question.mjs.");
  const [question] = lines.splice(at, 1);

  const write = (content) => {
    writeFileSync(file, `${content.join('\n')}\n`);
    // La fecha de antes: con la de ahora la sesion no esta "en calma" y la copia
    // propia la deja afuera del buscador (ver `fixtures.mjs`).
    utimesSync(file, written, written);
  };
  write(lines);

  return {
    async askNow(page) {
      const wake = page.locator('.conversation-wake button');
      await wake.click({ timeout: 15_000 });
      await wake.waitFor({ state: 'detached', timeout: 15_000 });
      const now = Date.now();
      write([...lines, JSON.stringify({ ...JSON.parse(question), timestamp: new Date(now).toISOString() })]);
      // Sin `pid`: el estado se busca por `sessionId`, y ese proceso no existe.
      writeFileSync(
        path.join(claudeDir, 'sessions', '1.json'),
        JSON.stringify({ sessionId: tab.sessionId, status: 'waiting', waitingFor: 'input needed', statusUpdatedAt: now }),
      );
      await page.locator('.question-option:not([disabled])').first().waitFor({ timeout: 15_000 });
    },
  };
}
