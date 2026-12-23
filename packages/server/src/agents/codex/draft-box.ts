import type { DraftBox, DraftStash } from '../adapter.js';
import { composerEnd, composerRow } from './composer-box.js';
import { codexScreenStatus } from './screen-status.js';

const EMPTY_PROMPT = /^Ask Codex to do anything[.!…]*$/i;

/** Lee solo la caja actual. Sin un pie reconocible, se trata como pantalla desconocida. */
export function readCodexDraftBox(lines: readonly string[]): DraftBox | null {
  if (codexScreenStatus(lines).activity !== 'idle') return null;
  const marker = composerRow(lines);
  if (marker < 0) return null;
  const end = composerEnd(lines, marker);
  if (end === null) return null;

  const body = lines.slice(marker, end);
  const first = (body[0] ?? '').trim().replace(/^›\s?/, '').trim();
  const remaining = body.slice(1).some((line) => line.trim().length > 0);
  return { text: remaining || (first.length > 0 && !EMPTY_PROMPT.test(first)), saved: false };
}

/** Codex no tiene una tecla verificada para apartar el texto del compositor. */
export const CODEX_DRAFT_STASH: DraftStash = { readBox: readCodexDraftBox };
