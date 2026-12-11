// Pantallas de Codex 0.172.0 y de Antigravity CLI 1.5.28 al abrir una conversacion nueva, leidas con
// el mismo emulador que la app (`@xterm/headless`, como `pty-screen.ts`), medidas el 11-12-2026 con
// `docs/herramientas/notas-nuevas/medir-63.mjs` (Codex con un proveedor falso) para mandar una nota a
// una conversacion nueva (hito 63, §10.25 y §12.20). Sin el logo de cada CLI, con la carpeta cambiada
// por D:\proyecto y la cuenta por usuario@ejemplo.com.

/** La caja vacia de Codex, lista para el primer mensaje. */
export const CODEX_READY = [
  '  >_ OpenAI Codex (v0.172.0)',
  '     loading',
  '     D:\\proyecto',
  '',
  '› Ask Codex to do anything',
  '',
  '  ? for shortcuts',
];

/** El aviso de una version nueva: tapo la caja vacia a los 0,62 a 0,75 s de verse. */
export const CODEX_UPDATE_MENU = [
  '',
  '  Update available · 0.172.0 → 0.177.1',
  '  Release notes: https://github.com/openai/codex/releases/latest',
  '',
  '› 1. Update now (runs `npm install -g @openai/codex`)',
  '  2. Skip',
  '  3. Skip until next version',
  '',
  '  enter continue · esc skip',
];

const UPDATE_BOX = [
  '╭─────────────────────────────────────────────────╮',
  '│ ✨ Update available! 0.172.0 -> 0.177.1         │',
  '│ Run npm install -g @openai/codex to update.     │',
  '│                                                 │',
  '│ See full release notes:                         │',
  '│ https://github.com/openai/codex/releases/latest │',
  '╰─────────────────────────────────────────────────╯',
];

/** Despues de cerrar el aviso con Esc: el recuadro queda arriba y la caja, lista. */
export const CODEX_READY_AFTER_UPDATE = [
  ...UPDATE_BOX,
  '',
  '  >_ OpenAI Codex (v0.172.0)',
  '     D:\\proyecto',
  '',
  '› Ask Codex to do anything',
  '',
  '  fake-model default · D:\\proyecto',
  '  ← for agents · ? for shortcuts',
];

/** La confianza en una carpeta de git que Codex no conoce. La caja asoma debajo, sin su pie. */
export const CODEX_TRUST_DIALOG = [
  '     loading',
  '  Folder access',
  '  D:\\proyecto',
  '',
  '  Trust this folder? Codex can read, edit, and run files here, subject',
  '  to your permission settings. Folder settings can run code',
  '  automatically, even without a model request. Continue only if you',
  '  trust these files. Your trust decision will be saved.',
  '',
  '› 1. Trust and continue',
  '  2. Back to Agent Command Center',
  '',
  '  enter continue · esc back',
  '',
  '› Ask Codex to do anything',
];

/**
 * Configurar su sandbox: con un CODEX_HOME nuevo, en una carpeta que no es de git o
 * despues de confiar en una. Salio a los 0,375 s de un destello de la caja vacia.
 */
export const CODEX_SANDBOX_MENU = [
  ...UPDATE_BOX,
  '',
  '     D:\\proyecto',
  '',
  '  Set up the Codex agent sandbox to protect your files and control',
  '  network access. Learn more',
  '  <https://developers.openai.com/codex/windows>',
  '',
  '› 1. Set up default sandbox (requires Administrator permissions)',
  '  2. Use non-admin sandbox (higher risk if prompt injected)',
  '  enter select · esc back',
];

const RULE = '─'.repeat(74);

/** La caja vacia de Antigravity, con su texto de ayuda y "? for shortcuts" al pie. */
export const ANTIGRAVITY_READY = [
  '',
  '                  Antigravity CLI 1.5.28',
  '                  usuario@ejemplo.com',
  '                  Gemini 4 Hydrogen (High)',
  '                  D:/proyecto',
  '',
  RULE,
  '> Accept-edits mode: file edits auto-approved (shift+tab to cycle)',
  RULE,
  '? for shortcuts                    accept-edits · Gemini 4 Hydrogen · high',
];

/** La confianza en una carpeta que Antigravity no conoce: arranca en "Yes" (§12.6). */
export const ANTIGRAVITY_TRUST_DIALOG = [
  'Accessing workspace:',
  'D:\\proyecto',
  '',
  'Do you trust the contents of this project?',
  'Antigravity CLI requires permission to read, edit, and execute files here.',
  '',
  '> Yes, I trust this folder',
  '  No, exit',
  '',
  '  ↑/↓ Navigate · enter Confirm',
  '',
  '                                   accept-edits · Gemini 4 Hydrogen · high',
];
