/**
 * Chequeo de Ajustes (Hito 41, §6.32).
 *
 *   npx tsx scripts/check-settings.mjs
 *
 * Lo que se rompe sin verse:
 *
 *  - **Un settings.json de antes** (sin consola ni CLIs) tiene que leerse igual,
 *    y un valor que no sirve caer a su defecto sin llevarse lo demas.
 *  - **Que consola abre una nueva.** "Automatico" tiene que dar lo de siempre
 *    —pwsh, powershell, cmd; $SHELL, bash, sh—, Git Bash se busca subiendo desde
 *    git.exe y nunca es el de System32, y una elegida que no esta cae a la
 *    automatica.
 *  - **Una CLI apagada** no se busca —no se corre su --version—, no es la de por
 *    defecto y su historial no se lee.
 *  - **Lo que se esconde**: la solapa CLI no se esconde nunca, ni el chat del
 *    telefono; una escondida que estaba elegida muestra la CLI.
 *  - **Las notas, ultima solapa del panel** (12-11-2026): el orden de las solapas
 *    es el de la tira del telefono y el de Ajustes, la guardada como notas se
 *    lee al recargar, y el telefono no las monta dentro del panel.
 *  - **Una ventana remota** no cambia los ajustes del servidor.
 *  - **La consola y la barra de proyectos** (22-10-2026): una terminal solo si
 *    se pide, y la barra se esconde al abrir una sesion nueva desde ella.
 *  - **La status line que falta para programar** (27-10-2026): la casilla de los
 *    mensajes programados nombra solo a la CLI instalada que la necesita y no
 *    la tiene, y el pedido para un agente lleva el fragmento tal cual.
 *  - **El esfuerzo al abrir** (hito 60, §4.8.2): un nivel escrito a mano que no
 *    es un nivel no se lee, uno que la CLI no declara no se guarda, y cambiarlo
 *    no pisa lo demas.
 *  - **El modelo al abrir** (hito 61, §4.8.3): lo mismo con un alias de modelo,
 *    y sin pisar el esfuerzo.
 *
 * Sobre una carpeta temporal propia: no toca la configuracion real, no lanza
 * ninguna consola ni ninguna CLI.
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseClientMessage, parseServerMessage, encodeServerMessage, shouldOfferAgentChoice } from '@agent-workbench/shared';
import { SettingsStore, parseAppSettings, defaultAppSettings } from '../src/settings-store.ts';
import { gitBashCandidates, locateShells, pickShell } from '../src/shell-locator.ts';
import { AgentRegistry } from '../src/agents/registry.ts';
import { AppSettingsChangeError, AppSettingsService } from '../src/app-settings-service.ts';
import { remoteRefusal } from '../src/remote-access.ts';
import { vaultOnlySessions } from '../src/session-index.ts';
import { HIDEABLE_PANELS, parseHiddenPanels, resolveHiddenPanels, serializeHiddenPanels, withPanelVisible } from '../../web/src/panel-visibility.ts';
import { effectivePanelTab, scheduledNeedsStatusLine, statusLineAgentPrompt, visiblePanelTabs } from '../../web/src/agent-ui.ts';
import { statusLineFragment } from '../src/agents/antigravity/statusline-script.ts';
import { claudeStatusLineFragment } from '../src/agents/claude-code/statusline-script.ts';
import { NARROW_VIEWS, narrowViews, panelTabOf } from '../../web/src/narrow-layout.ts';
import { shellToOpenOnUnfold } from '../../web/src/console-shells.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FALLO'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!ok) failures++;
};
const json = (value) => JSON.stringify(value);

const workDir = await mkdtemp(path.join(os.tmpdir(), 'aw-check-settings-'));

// --- 1. settings.json ------------------------------------------------------------
{
  const old = parseAppSettings({ version: 1, vault: { enabled: true, dir: null, toolResultMaxChars: 64000 } }, process.platform);
  check('1.1 un settings.json de antes se lee con la consola automatica y ninguna CLI apagada',
    old.console.shell === 'auto' && json(old.agents.disabled) === '[]' && old.vault.enabled === true, json(old));
  const odd = parseAppSettings(
    { version: 1, console: { shell: 'powershell-9000' }, agents: { disabled: ['codex', 'gemini-cli', 7, 'codex'] }, remote: { enabled: true, port: 30000 } },
    process.platform,
  );
  check('1.2 una consola que no se conoce cae a la automatica; una CLI que no se conoce se descarta, sin repetir',
    odd.console.shell === 'auto' && json(odd.agents.disabled) === '["codex"]' && odd.remote.port === 30000, json(odd));
  const good = parseAppSettings({ version: 1, console: { shell: 'git-bash' }, agents: { disabled: ['opencode'] } }, process.platform);
  check('1.3 lo que si sirve se lee', good.console.shell === 'git-bash' && json(good.agents.disabled) === '["opencode"]');
  check('1.4 sin la copia propia en el archivo, igual se leen la consola y las CLIs (no los salta el return temprano)',
    parseAppSettings({ version: 1, console: { shell: 'cmd' } }, process.platform).console.shell === 'cmd');

  const file = path.join(workDir, 'settings.json');
  const store = new SettingsStore(file, { log: { warn: () => undefined } });
  await store.load();
  await store.update({ remote: { enabled: true, port: 30000 } });
  await store.update({ console: { shell: 'pwsh' } });
  await store.update({ agents: { disabled: ['antigravity', 'antigravity'] } });
  const saved = JSON.parse(await readFile(file, 'utf8'));
  check('1.5 cambiar la consola y las CLIs no pierde el acceso remoto, y escribe sin repetir',
    saved.remote.port === 30000 && saved.console.shell === 'pwsh' && json(saved.agents.disabled) === '["antigravity"]', json(saved));
  const reread = new SettingsStore(file, { log: { warn: () => undefined } });
  await reread.load();
  check('1.6 lo escrito se vuelve a leer igual', json(reread.get()) === json(store.get()));
  check('1.7 lo que devuelve get() no se puede cambiar por afuera', (() => {
    try {
      store.get().agents.disabled.push('codex');
      return false;
    } catch {
      return true;
    }
  })());
  // Desde el hito 60 las CLIs traen tambien el esfuerzo al abrir, desde el 61 el modelo, y desde el 28-12 la CLI por defecto.
  check('1.8 los de por defecto', json(defaultAppSettings().console) === '{"shell":"auto"}' && json(defaultAppSettings().agents) === '{"disabled":[],"default":null,"launchEffort":{},"launchModel":{},"launchMode":{}}');

  // Hito 51: los mensajes programados, apagados si no se dice otra cosa.
  check('1.9 un settings.json de antes: los mensajes programados apagados',
    old.scheduledMessages.enabled === false && defaultAppSettings().scheduledMessages.enabled === false);
  check('1.10 encendido se lee; un valor que no es si o no, apagado',
    parseAppSettings({ version: 1, scheduledMessages: { enabled: true } }, process.platform).scheduledMessages.enabled === true &&
      parseAppSettings({ version: 1, scheduledMessages: { enabled: 'si' } }, process.platform).scheduledMessages.enabled === false &&
      parseAppSettings({ version: 1, scheduledMessages: true }, process.platform).scheduledMessages.enabled === false);
  await store.update({ scheduledMessages: { enabled: true } });
  const withScheduled = JSON.parse(await readFile(file, 'utf8'));
  check('1.11 encenderlo se escribe, sin perder lo demas',
    withScheduled.scheduledMessages?.enabled === true && withScheduled.console.shell === 'pwsh' && withScheduled.remote.port === 30000, json(withScheduled));
  // La otra instancia lo apaga: esta lo relee, y otro cambio suyo no lo vuelve a encender.
  const other = new SettingsStore(file, { log: { warn: () => undefined } });
  await other.load();
  await other.update({ scheduledMessages: { enabled: false } });
  check('1.12 releer trae lo que cambio la otra instancia', (await store.reloadScheduledMessages()) === true && store.get().scheduledMessages.enabled === false);
  check('1.13 releer sin cambios dice que no cambio nada', (await store.reloadScheduledMessages()) === false);
  await other.update({ scheduledMessages: { enabled: true } });
  await store.update({ console: { shell: 'cmd' } });
  check('1.14 cambiar la consola no pisa lo que encendio la otra',
    JSON.parse(await readFile(file, 'utf8')).scheduledMessages?.enabled === true && store.get().scheduledMessages.enabled === true);
}

// --- 2. Las consolas instaladas ------------------------------------------------------
{
  const probe = (platform, env, inPath, executables) => ({
    platform,
    env,
    findInPath: async (command) => inPath[command] ?? null,
    isExecutable: async (candidate) => executables.has(candidate),
  });
  const winEnv = { SystemRoot: 'C:\\Windows', ComSpec: 'C:\\Windows\\System32\\cmd.exe', ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' };
  const systemPs = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  const all = await locateShells(
    probe('win32', winEnv, { pwsh: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', git: 'C:\\Program Files\\Git\\cmd\\git.exe' }, new Set([systemPs, winEnv.ComSpec, gitBash])),
  );
  check('2.1 Windows: las cuatro, en el orden de la automatica',
    json(all.map((shell) => shell.id)) === json(['pwsh', 'powershell', 'cmd', 'git-bash']), json(all.map((shell) => shell.id)));
  check('2.2 las dos PowerShell se distinguen en Ajustes y en su solapa siguen siendo "PowerShell"',
    all[0].label === 'PowerShell 7' && all[1].label === 'Windows PowerShell' && all[0].location.name === 'PowerShell' && all[1].location.name === 'PowerShell');
  check('2.3 Git Bash interactivo y de inicio de sesion', json(all[3].location.args) === json(['--login', '-i']) && all[3].location.file === gitBash);
  check('2.4 automatica: pwsh, como siempre', pickShell(all, 'auto')?.file === all[0].location.file);
  check('2.5 elegida: la elegida', pickShell(all, 'git-bash')?.file === gitBash && pickShell(all, 'cmd')?.file === winEnv.ComSpec);

  const noPwsh = await locateShells(probe('win32', winEnv, {}, new Set([systemPs, winEnv.ComSpec])));
  check('2.6 sin pwsh ni git: powershell de la carpeta del sistema y cmd; elegir pwsh cae a la automatica',
    json(noPwsh.map((shell) => shell.id)) === json(['powershell', 'cmd']) && pickShell(noPwsh, 'pwsh')?.file === systemPs);
  const onlyGit = await locateShells(probe('win32', { ...winEnv, ComSpec: '' }, { git: 'C:\\Program Files\\Git\\cmd\\git.exe' }, new Set([gitBash])));
  check('2.7 con solo Git Bash, la automatica es ninguna: nunca una que no se eligio', pickShell(onlyGit, 'auto') === null && pickShell(onlyGit, 'git-bash')?.file === gitBash);

  const fromUcrt = gitBashCandidates('C:\\Program Files\\Git\\ucrt64\\bin\\git.exe', {});
  check('2.8 subiendo desde ucrt64\\bin\\git.exe se llega a Git\\bin\\bash.exe', fromUcrt.includes(gitBash), json(fromUcrt));
  const fromSystem = gitBashCandidates('C:\\Windows\\System32\\git.exe', { SystemRoot: 'C:\\Windows' });
  check('2.9 nada debajo de la carpeta del sistema: el bash.exe de ahi es WSL', fromSystem.every((candidate) => !candidate.toLowerCase().startsWith('c:\\windows')), json(fromSystem));

  const posix = await locateShells(probe('linux', { SHELL: '/bin/zsh' }, {}, new Set(['/bin/zsh', '/bin/bash', '/bin/sh'])));
  check('2.10 Linux: $SHELL primero (sin repetirlo), y la automatica es esa',
    json(posix.map((shell) => shell.id)) === json(['login', 'bash', 'sh']) && pickShell(posix, 'auto')?.file === '/bin/zsh', json(posix.map((shell) => shell.id)));
  const posixNoShell = await locateShells(probe('darwin', {}, {}, new Set(['/bin/bash', '/bin/sh', '/bin/zsh'])));
  check('2.11 sin $SHELL: bash, como antes; zsh se ofrece pero no es la automatica',
    pickShell(posixNoShell, 'auto')?.file === '/bin/bash' && pickShell(posixNoShell, 'zsh')?.file === '/bin/zsh');
}

// --- 3. Una CLI apagada ------------------------------------------------------------
{
  const located = [];
  const fakeAdapter = (id) => ({
    id,
    label: id,
    locate: async () => {
      located.push(id);
      return { resolvedPath: `/bin/${id}`, file: `/bin/${id}`, prefixArgs: [], version: '1.0' };
    },
  });
  const registry = new AgentRegistry([fakeAdapter('claude-code'), fakeAdapter('codex'), fakeAdapter('opencode')], ['claude-code', 'gemini-cli']);
  await registry.locateAll();
  check('3.1 una apagada no se busca: no se corre su --version', json(located.sort()) === json(['codex', 'opencode']), json(located));
  check('3.2 queda como no instalada, y la de por defecto es la siguiente',
    registry.get('claude-code')?.location === null && registry.defaultAgent() === 'codex');
  check('3.3 su historial no se lee', json(registry.historySources().map((entry) => entry.adapter.id)) === json(['codex', 'opencode']));
  check('3.4 una desconocida en la lista se ignora', json(registry.disabledIds()) === json(['claude-code']));

  // Sus sesiones en la copia propia tampoco vuelven a la barra como "copia".
  const copy = (agent, sessionId) => ({ agent, sessionId, cwd: 'D:\\p', group: 'g', title: 't', titleSource: 'ai', updatedAt: 1, sizeBytes: 1, partial: false });
  const shown = vaultOnlySessions([], [copy('codex', 'c1'), copy('opencode', 'o1'), copy('gemini-cli', 'g1')], new Map([['codex', 'off'], ['opencode', 'missing']]), true);
  check('3.5 una CLI apagada no devuelve sus copias a la barra; las demas y las importadas, si',
    json(shown.map((item) => item.agent).sort()) === json(['gemini-cli', 'opencode']), json(shown.map((item) => item.agent)));
}

// --- 4. El servicio de Ajustes ----------------------------------------------------
{
  const store = new SettingsStore(path.join(workDir, 'service', 'settings.json'), { log: { warn: () => undefined } });
  await store.load();
  const shells = [
    { id: 'pwsh', label: 'PowerShell 7', location: { file: 'pwsh.exe', args: ['-NoLogo'], name: 'PowerShell' } },
    { id: 'git-bash', label: 'Git Bash', location: { file: 'bash.exe', args: ['--login', '-i'], name: 'Git Bash' } },
  ];
  const changes = [];
  const service = new AppSettingsService({ settings: store, agents: { disabledIds: () => ['opencode'] }, shells, onShellChange: (shell) => changes.push(shell?.name ?? null) });
  const emitted = [];
  service.on('status', (status) => emitted.push(status));
  check('4.1 el estado: la automatica, las instaladas y la apagada del arranque',
    json(service.status()) === json({ consoleShell: 'auto', consoleShells: [{ id: 'pwsh', label: 'PowerShell 7' }, { id: 'git-bash', label: 'Git Bash' }], shellName: 'PowerShell', disabledAgents: [], disabledAtStart: ['opencode'], scheduledMessages: false, launchEffort: {}, launchModel: {}, launchMode: {}, helpOfferDismissed: false, defaultAgent: null }),
    json(service.status()));
  await service.update({ consoleShell: 'git-bash' });
  check('4.2 elegir Git Bash avisa al registro y a todas las ventanas',
    json(changes) === '["Git Bash"]' && emitted.at(-1)?.shellName === 'Git Bash' && service.currentShell()?.name === 'Git Bash');
  const refused = await service.update({ consoleShell: 'cmd' }).then(() => null, (error) => error);
  check('4.3 una consola que no esta instalada no se acepta', refused instanceof AppSettingsChangeError && store.get().console.shell === 'git-bash');
  await service.update({ disabledAgents: ['codex'] });
  check('4.4 apagar una CLI se guarda, y lo del arranque no cambia hasta reiniciar',
    json(service.status().disabledAgents) === '["codex"]' && json(service.status().disabledAtStart) === '["opencode"]' && changes.length === 1);
  // Hito 51.
  const before = emitted.length;
  await service.update({ scheduledMessages: true });
  check('4.5 encender los mensajes programados se guarda y avisa a todas las ventanas',
    service.scheduledMessagesEnabled() === true && emitted.length === before + 1 && emitted.at(-1)?.scheduledMessages === true && changes.length === 1);
  const otherStore = new SettingsStore(path.join(workDir, 'service', 'settings.json'), { log: { warn: () => undefined } });
  await otherStore.load();
  await otherStore.update({ scheduledMessages: { enabled: false } });
  await service.refreshScheduledMessages();
  check('4.6 apagado desde la otra instancia: se entera al releer y avisa',
    service.scheduledMessagesEnabled() === false && emitted.at(-1)?.scheduledMessages === false);
  const quiet = emitted.length;
  await service.refreshScheduledMessages();
  check('4.7 releer sin cambios no avisa', emitted.length === quiet);
}

// --- 5. El protocolo ----------------------------------------------------------------
{
  check('5.1 settings.update con una consola o con las CLIs',
    json(parseClientMessage(json({ type: 'settings.update', consoleShell: 'git-bash' }))) === json({ type: 'settings.update', consoleShell: 'git-bash' }) &&
      json(parseClientMessage(json({ type: 'settings.update', disabledAgents: ['codex', 'gemini-cli'] }))) === json({ type: 'settings.update', disabledAgents: ['codex'] }));
  check('5.2 un settings.update vacio, con una consola desconocida o con una ruta, no se lee',
    parseClientMessage(json({ type: 'settings.update' })) === null &&
      parseClientMessage(json({ type: 'settings.update', consoleShell: 'C:\\Windows\\System32\\cmd.exe' })) === null &&
      parseClientMessage(json({ type: 'settings.update', disabledAgents: 'codex' })) === null);
  const status = { consoleShell: 'auto', consoleShells: [{ id: 'cmd', label: 'cmd' }, { id: 'nada', label: 'x' }], shellName: null, disabledAgents: [], disabledAtStart: [] };
  const parsed = parseServerMessage(encodeServerMessage({ type: 'settings.status', settings: status }));
  check('5.3 settings.status: una consola desconocida se descarta sola, sin llevarse el resto',
    parsed?.type === 'settings.status' && json(parsed.settings.consoleShells) === '[{"id":"cmd","label":"cmd"}]' && parsed.settings.shellName === null, json(parsed));
  check('5.4 una ventana remota no cambia los ajustes del servidor; una del anfitrion si',
    remoteRefusal('settings.update', true)?.key === 'settingsHostOnly' && remoteRefusal('settings.update', false) === null);
  check('5.5 settings.update con solo los mensajes programados (hito 51)',
    json(parseClientMessage(json({ type: 'settings.update', scheduledMessages: true }))) === json({ type: 'settings.update', scheduledMessages: true }) &&
      parseClientMessage(json({ type: 'settings.update', scheduledMessages: 1 })) === null);
  check('5.6 programar desde un equipo remoto si se atiende: es como mandar un mensaje',
    remoteRefusal('schedule.create', true) === null && remoteRefusal('schedule.cancel', true) === null && remoteRefusal('schedule.sendNow', true) === null);
}

// --- 6. Lo que se esconde -------------------------------------------------------------
{
  const hidden = parseHiddenPanels('notes, console,cli,chat,raro');
  check('6.1 se leen las que se conocen; la CLI y el chat no se pueden esconder',
    json([...hidden].sort()) === json(['console', 'notes']), json([...hidden]));
  check('6.2 ida y vuelta, en el orden de la lista', serializeHiddenPanels(hidden) === 'notes,console' && parseHiddenPanels('').size === 0);
  for (const count of [0, 1, 2, 5]) {
    const agents = Array.from({ length: count }, () => ({ available: true }));
    agents.push({ available: false });
    const multipleClis = shouldOfferAgentChoice(agents);
    check(`6.2b con ${count} CLIs disponibles y sin preferencias, Memoria ${count > 1 ? 'se muestra' : 'se esconde'}`,
      resolveHiddenPanels(null, multipleClis).has('memory') === (count <= 1));
    for (const raw of ['memory,notes', 'none', '']) {
      const saved = parseHiddenPanels(raw);
      check(`6.2c con ${count} CLIs se respeta la preferencia guardada "${raw}"`,
        resolveHiddenPanels(saved, multipleClis) === saved);
    }
  }
  check('6.2d mostrar todos los paneles se guarda como "none"',
    serializeHiddenPanels(new Set()) === 'none' && parseHiddenPanels('none').size === 0);
  check('6.3 mostrar y esconder', json([...withPanelVisible(withPanelVisible(hidden, 'notes', true), 'git', false)].sort()) === json(['console', 'git']));
  check('6.4 Ajustes lista seis, sin la CLI', HIDEABLE_PANELS.length === 6 && !HIDEABLE_PANELS.includes('cli'));
  const tabs = ['cli', 'git', 'files', 'plans', 'memory'].map((id) => ({ id }));
  const all = new Set(['cli', 'git', 'files', 'plans', 'memory']);
  check('6.5 las solapas: se van las escondidas, la CLI nunca',
    json(visiblePanelTabs(tabs, true, new Set(['git', 'memory'])).map((tab) => tab.id)) === json(['cli', 'files', 'plans']) &&
      json(visiblePanelTabs(tabs, true, all).map((tab) => tab.id)) === json(['cli']));
  check('6.6 una escondida que estaba elegida muestra la CLI; sin esconder, como antes',
    effectivePanelTab('files', true, new Set(['files'])) === 'cli' && effectivePanelTab('files', true) === 'files' && effectivePanelTab('plans', false) === 'cli');
  check('6.7 el telefono: las vistas escondidas no se ofrecen; el chat y la CLI siempre',
    json(narrowViews({ hasTab: true, plansAvailable: true, hidden: new Set(['console', 'notes', 'chat', 'cli']) })) === json(['chat', 'cli', 'git', 'files', 'plans', 'memory']) &&
      json(narrowViews({ hasTab: false, plansAvailable: true, hidden: new Set(['notes']) })) === json(['chat']));

  // Las notas, ultima solapa del panel (12-11-2026). Vivian al pie de la columna y,
  // abiertas junto a la consola, le dejaban a la CLI unas pocas filas (8 en una
  // ventana de 900 px): Codex recorta sus menus con una terminal baja. Van despues
  // de Memoria porque es el orden de la tira del telefono, un solo orden en las dos
  // vistas. La lista de solapas se lee del fuente: el componente trae React y no se
  // importa desde aqui.
  const sidePanel = await readFile(new URL('../../web/src/SidePanel.tsx', import.meta.url), 'utf8');
  const appSource = await readFile(new URL('../../web/src/App.tsx', import.meta.url), 'utf8');
  const tabsAt = sidePanel.indexOf('export const PANEL_TABS');
  const panelTabIds = tabsAt === -1 ? [] : [...sidePanel.slice(tabsAt, sidePanel.indexOf('];', tabsAt)).matchAll(/id: '(\w+)'/g)].map((match) => match[1]);
  check('6.8 las solapas del panel, con las notas al final', json(panelTabIds) === json(['cli', 'git', 'files', 'plans', 'memory', 'notes']), json(panelTabIds));
  check('6.9 el orden de las solapas es el de la tira del telefono',
    panelTabIds.length > 0 && json(NARROW_VIEWS.filter((view) => panelTabIds.includes(view))) === json(panelTabIds));
  check('6.10 Ajustes lista toda solapa menos la CLI, en su orden, y la consola al final',
    json(HIDEABLE_PANELS) === json([...panelTabIds.filter((id) => id !== 'cli'), 'console']), json(HIDEABLE_PANELS));
  check('6.11 la solapa guardada se lee al recargar: el lector de App.tsx conoce cada solapa',
    panelTabIds.length > 0 && panelTabIds.every((id) => new RegExp(`raw === '${id}'`).test(appSource)));
  check('6.12 las notas escondidas en Ajustes muestran la CLI; a la vista, se quedan',
    effectivePanelTab('notes', true) === 'notes' && effectivePanelTab('notes', false) === 'notes' &&
      effectivePanelTab('notes', true, new Set(['notes'])) === 'cli');
  check('6.13 el telefono tiene su vista de notas y el panel no las monta en la vista angosta',
    panelTabOf('notes') === null && /notes=\{narrow \? null : notesElement\}/.test(appSource));
  check('6.14 el pie de la columna trae las notas solo sin ninguna pestana; con una, son la solapa',
    /\{activeTerminal === null && notesElement\}/.test(appSource));
}

// --- 7. La consola: una terminal solo si se pide (22-10-2026) ---------------------------
//
// Hasta el 22-10-2026, con la consola a la vista, toda pestana de un proyecto sin
// terminal abria una: abrir una sesion o pasar a otro proyecto dejaba andando un
// proceso que nadie pidio. Lo que se rompe sin verse: que vuelva a abrirse una
// sola, o que desplegar la consola en un proyecto sin ninguna deje de abrirla.
{
  const A = 'D:\\proyectos\\uno';
  const B = 'D:\\proyectos\\dos';
  const unfold = (cwd, shellCwds, shellAvailable = true) => shellToOpenOnUnfold({ cwd, shellCwds, shellAvailable });
  check('7.1 desplegar la consola en un proyecto sin ninguna abre una, ahi, aunque otro proyecto tenga', unfold(A, []) === A && unfold(A, [B]) === A);
  check('7.2 con una abierta en el proyecto, desplegarla no abre otra', unfold(A, [B, A]) === null);
  check('7.3 sin pestana, o sin consola en el sistema, no se abre nada', unfold(null, []) === null && unfold(A, [], false) === null);

  // La pagina abre una terminal en dos sitios, los dos un clic: el `+` y el
  // enlace del hueco (`openConsoleHere`), y desplegar la consola. Ninguno puede
  // ser un efecto, que corre al cambiar de pestana sin que nadie lo pida.
  const app = await readFile(new URL('../../web/src/App.tsx', import.meta.url), 'utf8');
  const openers = [...app.matchAll(/\bopenShell\(/g)].map(({ index }) => {
    const before = app.slice(0, index);
    if (before.lastIndexOf('useEffect(') > before.lastIndexOf('= useCallback(')) return 'useEffect';
    return [...before.matchAll(/const (\w+) = useCallback\(/g)].pop()?.[1] ?? '?';
  });
  check('7.4 ningun efecto abre una terminal: solo el `+`, el enlace y desplegar la consola',
    json(openers.sort()) === json(['openConsoleHere', 'unfoldConsole']), json(openers));
  check('7.5 la barra plegada despliega por `unfoldConsole`, y el ▾ solo pliega',
    /className="strip-collapsed"\s+onClick=\{unfoldConsole\}/.test(app) && /onCollapse=\{narrow \? \(\) => changeNarrowView\('chat'\) : toggleConsole\}/.test(app));
  check('7.6 ocultar el panel esconde la columna entera aunque la consola este abierta',
    /const rightColumnOpen = panelVisible;/.test(app) && !/panelVisible \|\| consoleShown/.test(app));
}

// --- 8. La barra de proyectos se esconde al abrir una sesion nueva desde ella (22-10-2026) --
//
// El `+` de un proyecto (y su menu), el de proyecto nuevo y la rama aparte la
// esconden cuando llega la pestana; una sesion del historial no, para poder
// mirar varias seguidas. Lo que se rompe sin verse: que uno de los tres caminos
// deje de esconderla, o que el del historial empiece a hacerlo.
{
  const app = await readFile(new URL('../../web/src/App.tsx', import.meta.url), 'utf8');
  const worktrees = await readFile(new URL('../../web/src/useWorktrees.ts', import.meta.url), 'utf8');
  const handler = (prop) => app.match(new RegExp(`${prop}=\\{[\\s\\S]*?\\n      \\}\\}`))?.[0] ?? '';
  check('8.1 el + de un proyecto y su menu la esconden cuando llega la pestana',
    /openTerminal\(\{[\s\S]*?onOpened: hideSidebarAfterOpen \}\);/.test(handler('onOpenProject')));
  check('8.2 la rama aparte tambien: el dialogo avisa cuando llega la pestana de la rama',
    /hideSidebarAfterOpen,?\s*\);/.test(handler('onNewWorktree')) && /createOpened\.current = null;\s*opened\?\.\(\);/.test(worktrees));
  check('8.3 proyecto nuevo tambien', /setPickerFor\(null\);\s*openTerminal\(\{ cwd, onOpened: hideSidebarAfterOpen \}\);/.test(app));
  check('8.4 una sesion del historial no la esconde', handler('onOpenSession').length > 0 && !/hideSidebar/.test(handler('onOpenSession')));
  check('8.5 en la vista angosta no la toca: ahi es un cajon, que ya se cierra al elegir',
    /const hideSidebarAfterOpen = useCallback\(\(\) => \{\s*if \(narrow\) return;/.test(app));
}

// --- 9. La status line que falta para programar (27-10-2026) ---------------------------
//
// Pedido del usuario: la ayuda de la casilla nombraba a Antigravity CLI tambien
// a quien no la usa o ya tiene su status line. Ahora la nombra una linea aparte,
// solo con la casilla encendida y solo para la CLI instalada y prendida que la
// necesita para programar. Lo que se rompe sin verse: que vuelva la frase fija,
// que la linea salga con la status line activa, o que el pedido para un agente
// cambie el comando (en Windows, una comilla de mas o de menos lo rompe).
{
  const missing = { state: 'missing', settingsPath: 's', scriptPath: 'x', fragment: '{}' };
  const cli = (id, over = {}) => ({
    id,
    label: id,
    available: true,
    statusLine: missing,
    capabilities: { scheduledSend: false },
    ...over,
  });
  const ids = (agents, disabled = []) => json(scheduledNeedsStatusLine(agents, disabled).map((agent) => agent.id));
  check('9.1 instalada, sin status line y sin programar: se nombra', ids([cli('antigravity')]) === json(['antigravity']));
  for (const state of ['other-command', 'disabled', 'unreadable']) {
    check(`9.2 con la status line "${state}" tambien`, ids([cli('antigravity', { statusLine: { ...missing, state } })]) === json(['antigravity']));
  }
  check('9.3 con la status line activa, no (el caso del usuario)',
    ids([cli('antigravity', { statusLine: { ...missing, state: 'active' } })]) === '[]');
  check('9.4 no instalada, no', ids([cli('antigravity', { available: false })]) === '[]');
  check('9.5 apagada en Ajustes, no', ids([cli('antigravity')], ['antigravity']) === '[]');
  check('9.6 sin status line opcional (Codex, OpenCode, Pi), no', ids([cli('codex', { statusLine: null })]) === '[]');
  check('9.7 una CLI que ya programa sin ella, no', ids([cli('otra', { capabilities: { scheduledSend: true } })]) === '[]');
  check('9.8 Claude Code: su status line del plan no cuenta (va en planLimitsSetup)',
    ids([cli('claude-code', { statusLine: null, capabilities: { scheduledSend: true }, planLimitsSetup: missing })]) === '[]');

  const locales = ['en', 'es', 'de', 'fr', 'pt-BR', 'ru', 'ja', 'ko', 'zh-CN'];
  const named = [];
  for (const locale of locales) {
    const texts = JSON.parse(await readFile(new URL(`../../web/src/i18n/locales/${locale}.json`, import.meta.url), 'utf8'));
    if (/Antigravity|Claude|Codex|OpenCode|\bPi\b/.test(texts['settings.scheduled.hint'])) named.push(locale);
  }
  check('9.9 la ayuda de la casilla no nombra ninguna CLI, en los nueve idiomas', named.length === 0, json(named));

  const dialog = await readFile(new URL('../../web/src/SettingsDialog.tsx', import.meta.url), 'utf8');
  check('9.10 la linea sale solo con la casilla encendida',
    /\{shownScheduled &&\s*scheduledNeedsStatusLine\(agents, shownDisabled\)/.test(dialog));

  for (const [label, fragment, settingsPath] of [
    ['Antigravity CLI', statusLineFragment('C:\\Users\\u\\AppData\\Roaming\\agent-workbench\\integrations\\antigravity-statusline.mjs', 'win32'),
      'C:\\Users\\u\\.gemini\\antigravity-cli\\settings.json'],
    ['Claude Code', claudeStatusLineFragment('C:\\Users\\u\\AppData\\Roaming\\agent-workbench\\integrations\\claude-statusline.mjs', 'win32'),
      'C:\\Users\\u\\.claude\\settings.json'],
  ]) {
    const prompt = statusLineAgentPrompt({ settingsPath, fragment }, label) ?? '';
    check(`9.11 ${label}: el pedido lleva el fragmento tal cual, el archivo y la CLI`,
      fragment !== null && prompt.includes(fragment) && prompt.includes(settingsPath) && prompt.includes(label), prompt.slice(0, 80));
  }
  check('9.12 sin fragmento posible no hay pedido', statusLineAgentPrompt({ settingsPath: 's', fragment: null }, 'X') === null);
}

// --- 10. El esfuerzo al abrir (hito 60, §4.8.2) -------------------------------------------
//
// Lo que se rompe sin verse: un nivel escrito a mano en `settings.json` que llega
// a la linea de comandos (con un shim `.cmd` pasa por `cmd /c`), un cambio que
// pisa lo demas, un nivel que la CLI no declara que se guarda igual, y un
// servidor anterior que deja a la web sin estado.
{
  const warnings = [];
  const read = (agents) => parseAppSettings({ version: 1, agents }, process.platform, (message) => warnings.push(message));
  check('10.1 sin el campo: ninguna CLI tiene esfuerzo al abrir',
    json(parseAppSettings({ version: 1, agents: { disabled: ['codex'] } }, process.platform).agents.launchEffort) === '{}' &&
      json(parseAppSettings({ version: 1 }, process.platform).agents.launchEffort) === '{}');
  check('10.2 uno valido se lee', json(read({ launchEffort: { 'claude-code': 'max' } }).agents.launchEffort) === '{"claude-code":"max"}');
  const odd = read({
    disabled: ['opencode'],
    launchEffort: { 'claude-code': 'max&calc', codex: 'MAX', opencode: '', pi: 7, 'gemini-cli': 'max', ['x'.repeat(200)]: 'high', antigravity: 'high' },
  });
  check('10.3 un nivel sin forma de nivel o una CLI desconocida se descartan, sin llevarse el resto ni las apagadas',
    json(odd.agents.launchEffort) === '{"antigravity":"high"}' && json(odd.agents.disabled) === '["opencode"]', json(odd.agents));
  check('10.4 y se avisa por consola, con el nombre recortado',
    warnings.length === 1 && warnings[0].includes('"claude-code"') && !warnings[0].includes('x'.repeat(41)), json(warnings));
  check('10.5 un launchEffort que no es un objeto se ignora entero', json(read({ launchEffort: ['max'] }).agents.launchEffort) === '{}');

  const file = path.join(workDir, 'effort', 'settings.json');
  const store = new SettingsStore(file, { log: { warn: () => undefined } });
  await store.load();
  await store.update({ console: { shell: 'cmd' }, agents: { disabled: ['codex'] } });
  await store.update({ agents: { launchEffort: { agent: 'claude-code', effort: 'max' } } });
  let saved = JSON.parse(await readFile(file, 'utf8'));
  // Desde el hito 61 el archivo lleva tambien el modelo al abrir, y desde el 28-12 la CLI por defecto.
  check('10.6 elegirlo se escribe, sin pisar la consola ni las CLIs apagadas',
    json(saved.agents) === '{"disabled":["codex"],"default":null,"launchEffort":{"claude-code":"max"},"launchModel":{},"launchMode":{}}' && saved.console.shell === 'cmd', json(saved));
  await store.update({ agents: { disabled: [] } });
  check('10.7 cambiar las apagadas no lo borra', json(store.get().agents.launchEffort) === '{"claude-code":"max"}');
  const badLevel = await store.update({ agents: { launchEffort: { agent: 'claude-code', effort: 'max&calc' } } }).then(() => null, (error) => error);
  const badAgent = await store.update({ agents: { launchEffort: { agent: 'gemini-cli', effort: 'max' } } }).then(() => null, (error) => error);
  check('10.8 un nivel o una CLI que no sirven no se escriben, y queda lo de antes',
    badLevel instanceof Error && badAgent instanceof Error && json(store.get().agents.launchEffort) === '{"claude-code":"max"}');
  check('10.9 lo que devuelve get() no se puede cambiar por afuera', (() => {
    try {
      store.get().agents.launchEffort['claude-code'] = 'low';
      return store.get().agents.launchEffort['claude-code'] === 'max';
    } catch {
      return true;
    }
  })());
  await store.update({ agents: { launchEffort: { agent: 'claude-code', effort: null } } });
  saved = JSON.parse(await readFile(file, 'utf8'));
  check('10.10 "El de su configuracion" lo quita del archivo', json(saved.agents.launchEffort) === '{}', json(saved.agents));

  // El servicio: solo un nivel que esa CLI declara al arrancar.
  const serviceStore = new SettingsStore(path.join(workDir, 'effort-service', 'settings.json'), { log: { warn: () => undefined } });
  await serviceStore.load();
  const declared = { 'claude-code': { adapter: { capabilities: { launchEfforts: ['low', 'medium', 'high', 'xhigh', 'max'] } }, location: null } };
  const agents = {
    disabledIds: () => [],
    get: (id) => declared[id] ?? (id === 'codex' ? { adapter: { capabilities: {} }, location: null } : null),
  };
  const service = new AppSettingsService({ settings: serviceStore, agents, shells: [], onShellChange: () => undefined });
  const emitted = [];
  service.on('status', (status) => emitted.push(status));
  check('10.11 el estado lo trae, vacio al empezar', json(service.status().launchEffort) === '{}');
  await service.update({ launchEffort: { agent: 'claude-code', effort: 'max' } });
  check('10.12 elegir Maximo se guarda y avisa a todas las ventanas',
    serviceStore.get().agents.launchEffort['claude-code'] === 'max' && emitted.at(-1)?.launchEffort['claude-code'] === 'max');
  const refusals = [];
  for (const change of [
    { agent: 'claude-code', effort: 'minimal' },
    { agent: 'codex', effort: 'max' },
    { agent: 'opencode', effort: 'max' },
  ]) {
    refusals.push(await service.update({ launchEffort: change }).then(() => null, (error) => error?.reason ?? String(error)));
  }
  check('10.13 un nivel que la CLI no declara, una CLI sin la capacidad o una que no esta: no se aceptan',
    json(refusals) === json(['effort-not-offered', 'effort-not-offered', 'effort-not-offered']) &&
      serviceStore.get().agents.launchEffort['claude-code'] === 'max', json(refusals));
  await service.update({ launchEffort: { agent: 'codex', effort: null } });
  check('10.14 quitarlo vale siempre, tambien para una CLI sin la capacidad', json(serviceStore.get().agents.launchEffort) === '{"claude-code":"max"}');

  // El protocolo.
  const update = (launchEffort) => parseClientMessage(json({ type: 'settings.update', launchEffort }));
  check('10.15 settings.update con el esfuerzo de una CLI, o null para quitarlo',
    json(update({ agent: 'claude-code', effort: 'max' })) === json({ type: 'settings.update', launchEffort: { agent: 'claude-code', effort: 'max' } }) &&
      json(update({ agent: 'claude-code', effort: null })) === json({ type: 'settings.update', launchEffort: { agent: 'claude-code', effort: null } }));
  check('10.16 con una CLI desconocida, un nivel sin forma de nivel o sin el nivel, no se lee',
    update({ agent: 'gemini-cli', effort: 'max' }) === null && update({ agent: 'claude-code', effort: 'max&calc' }) === null &&
      update({ agent: 'claude-code' }) === null && update('max') === null);
  const base = { consoleShell: 'auto', consoleShells: [], shellName: null, disabledAgents: [], disabledAtStart: [] };
  const withEffort = parseServerMessage(encodeServerMessage({ type: 'settings.status', settings: { ...base, launchEffort: { 'claude-code': 'max', codex: 'MAX', nadie: 'max' } } }));
  const older = parseServerMessage(encodeServerMessage({ type: 'settings.status', settings: base }));
  check('10.17 settings.status: lo que no sirve se descarta, y un servidor anterior no trae ninguno',
    withEffort?.type === 'settings.status' && json(withEffort.settings.launchEffort) === '{"claude-code":"max"}' &&
      older?.type === 'settings.status' && json(older.settings.launchEffort) === '{}', json([withEffort, older]));
  check('10.18 una ventana remota tampoco lo cambia', remoteRefusal('settings.update', true)?.key === 'settingsHostOnly');

  // Ajustes: la fila sale solo para la CLI instalada, prendida y con la capacidad, y se apaga en una ventana remota.
  const dialog = await readFile(new URL('../../web/src/SettingsDialog.tsx', import.meta.url), 'utf8');
  check('10.19 la fila solo para las CLIs instaladas y prendidas que declaran launchEfforts',
    /agent\.available && !shownDisabled\.includes\(agent\.id\) && \(agent\.capabilities\.launchEfforts\?\.length \?\? 0\) > 0/.test(dialog));
  check('10.20 el menu se apaga donde no se pueden cambiar los ajustes del servidor, y vacio es "El de su configuracion"',
    /className="agent-select settings-select"[\s\S]{0,120}disabled=\{!serverEditable\}/.test(dialog) &&
      /<option value="">\{t\('settings\.launchEffort\.cli'\)\}<\/option>/.test(dialog));
  const named = [];
  for (const locale of ['en', 'es', 'de', 'fr', 'pt-BR', 'ru', 'ja', 'ko', 'zh-CN']) {
    const texts = JSON.parse(await readFile(new URL(`../../web/src/i18n/locales/${locale}.json`, import.meta.url), 'utf8'));
    const own = [texts['settings.launchEffort.hint'], texts['settings.launchEffort.cli'], texts['settings.launchEffort.label']];
    if (own.some((text) => typeof text !== 'string' || /Antigravity|Claude|Codex|OpenCode|\bPi\b/.test(text))) named.push(locale);
    if (!texts['settings.launchEffort.label'].includes('{{agent}}')) named.push(`${locale} sin {{agent}}`);
  }
  check('10.21 los textos no nombran ninguna CLI: la etiqueta la recibe', named.length === 0, json(named));
}

// --- 11. El modelo al abrir (hito 61, §4.8.3) ---------------------------------------------
//
// Lo mismo que el 10, con un alias de modelo: uno escrito a mano que llega a la
// linea de comandos sin ser un alias (con un shim `.cmd` pasa por `cmd /c`), un
// cambio que pisa el esfuerzo o lo demas, un alias que la CLI no declara que se
// guarda igual, y un servidor anterior que deja a la web sin estado.
{
  const warnings = [];
  const read = (agents) => parseAppSettings({ version: 1, agents }, process.platform, (message) => warnings.push(message));
  check('11.1 sin el campo: ninguna CLI tiene modelo al abrir',
    json(parseAppSettings({ version: 1, agents: { disabled: ['codex'], launchEffort: { 'claude-code': 'max' } } }, process.platform).agents.launchModel) === '{}' &&
      json(parseAppSettings({ version: 1 }, process.platform).agents.launchModel) === '{}');
  check('11.2 uno valido se lee, con su variante', json(read({ launchModel: { 'claude-code': 'opus[1m]' } }).agents.launchModel) === '{"claude-code":"opus[1m]"}');
  const odd = read({
    disabled: ['opencode'],
    launchEffort: { 'claude-code': 'max' },
    launchModel: { 'claude-code': 'opus&calc', codex: 'Opus', opencode: '', pi: 7, 'gemini-cli': 'opus', ['x'.repeat(200)]: 'opus', antigravity: 'fable[1m]' },
  });
  check('11.3 un alias sin forma de alias o una CLI desconocida se descartan, sin llevarse el resto, el esfuerzo ni las apagadas',
    json(odd.agents.launchModel) === '{"antigravity":"fable[1m]"}' && json(odd.agents.launchEffort) === '{"claude-code":"max"}' &&
      json(odd.agents.disabled) === '["opencode"]', json(odd.agents));
  check('11.4 y se avisa por consola, con el nombre recortado',
    warnings.length === 1 && warnings[0].includes('launch model') && warnings[0].includes('"claude-code"') && !warnings[0].includes('x'.repeat(41)),
    json(warnings));
  check('11.5 un launchModel que no es un objeto se ignora entero', json(read({ launchModel: ['opus'] }).agents.launchModel) === '{}');

  const file = path.join(workDir, 'model', 'settings.json');
  const store = new SettingsStore(file, { log: { warn: () => undefined } });
  await store.load();
  await store.update({ console: { shell: 'cmd' }, agents: { disabled: ['codex'] } });
  await store.update({ agents: { launchEffort: { agent: 'claude-code', effort: 'max' } } });
  await store.update({ agents: { launchModel: { agent: 'claude-code', model: 'opus[1m]' } } });
  let saved = JSON.parse(await readFile(file, 'utf8'));
  check('11.6 elegirlo se escribe, sin pisar la consola, las CLIs apagadas ni el esfuerzo',
    json(saved.agents) === '{"disabled":["codex"],"default":null,"launchEffort":{"claude-code":"max"},"launchModel":{"claude-code":"opus[1m]"},"launchMode":{}}' &&
      saved.console.shell === 'cmd', json(saved));
  await store.update({ agents: { disabled: [] } });
  await store.update({ agents: { launchEffort: { agent: 'claude-code', effort: null } } });
  check('11.7 cambiar las apagadas o quitar el esfuerzo no lo borra', json(store.get().agents.launchModel) === '{"claude-code":"opus[1m]"}');
  const badModel = await store.update({ agents: { launchModel: { agent: 'claude-code', model: 'opus&calc' } } }).then(() => null, (error) => error);
  const badAgent = await store.update({ agents: { launchModel: { agent: 'gemini-cli', model: 'opus' } } }).then(() => null, (error) => error);
  check('11.8 un alias o una CLI que no sirven no se escriben, y queda lo de antes',
    badModel instanceof Error && badAgent instanceof Error && json(store.get().agents.launchModel) === '{"claude-code":"opus[1m]"}');
  check('11.9 lo que devuelve get() no se puede cambiar por afuera', (() => {
    try {
      store.get().agents.launchModel['claude-code'] = 'haiku';
      return store.get().agents.launchModel['claude-code'] === 'opus[1m]';
    } catch {
      return true;
    }
  })());
  await store.update({ agents: { launchModel: { agent: 'claude-code', model: null } } });
  saved = JSON.parse(await readFile(file, 'utf8'));
  check('11.10 "El de su configuracion" lo quita del archivo', json(saved.agents.launchModel) === '{}', json(saved.agents));

  // El servicio: solo un alias que esa CLI declara al arrancar.
  const serviceStore = new SettingsStore(path.join(workDir, 'model-service', 'settings.json'), { log: { warn: () => undefined } });
  await serviceStore.load();
  const declared = {
    'claude-code': { adapter: { capabilities: { launchModels: ['opus', 'opus[1m]', 'sonnet', 'sonnet[1m]', 'haiku', 'fable', 'fable[1m]'] } }, location: null },
  };
  const agents = {
    disabledIds: () => [],
    get: (id) => declared[id] ?? (id === 'codex' ? { adapter: { capabilities: {} }, location: null } : null),
  };
  const service = new AppSettingsService({ settings: serviceStore, agents, shells: [], onShellChange: () => undefined });
  const emitted = [];
  service.on('status', (status) => emitted.push(status));
  check('11.11 el estado lo trae, vacio al empezar', json(service.status().launchModel) === '{}');
  await service.update({ launchModel: { agent: 'claude-code', model: 'opus[1m]' } });
  check('11.12 elegir Opus · 1M se guarda y avisa a todas las ventanas',
    serviceStore.get().agents.launchModel['claude-code'] === 'opus[1m]' && emitted.at(-1)?.launchModel['claude-code'] === 'opus[1m]');
  const refusals = [];
  for (const change of [
    { agent: 'claude-code', model: 'haiku[1m]' },
    { agent: 'claude-code', model: 'claude-opus-5-5' },
    { agent: 'codex', model: 'opus' },
    { agent: 'opencode', model: 'opus' },
  ]) {
    refusals.push(await service.update({ launchModel: change }).then(() => null, (error) => error?.reason ?? String(error)));
  }
  check('11.13 un alias que la CLI no declara, una CLI sin la capacidad o una que no esta: no se aceptan',
    json(refusals) === json(['model-not-offered', 'model-not-offered', 'model-not-offered', 'model-not-offered']) &&
      serviceStore.get().agents.launchModel['claude-code'] === 'opus[1m]', json(refusals));
  await service.update({ launchModel: { agent: 'codex', model: null } });
  check('11.14 quitarlo vale siempre, tambien para una CLI sin la capacidad', json(serviceStore.get().agents.launchModel) === '{"claude-code":"opus[1m]"}');

  // El protocolo.
  const update = (launchModel) => parseClientMessage(json({ type: 'settings.update', launchModel }));
  check('11.15 settings.update con el modelo de una CLI, o null para quitarlo',
    json(update({ agent: 'claude-code', model: 'opus[1m]' })) === json({ type: 'settings.update', launchModel: { agent: 'claude-code', model: 'opus[1m]' } }) &&
      json(update({ agent: 'claude-code', model: null })) === json({ type: 'settings.update', launchModel: { agent: 'claude-code', model: null } }));
  check('11.16 con una CLI desconocida, un alias sin forma de alias o sin el alias, no se lee',
    update({ agent: 'gemini-cli', model: 'opus' }) === null && update({ agent: 'claude-code', model: 'opus&calc' }) === null &&
      update({ agent: 'claude-code' }) === null && update('opus') === null);
  const base = { consoleShell: 'auto', consoleShells: [], shellName: null, disabledAgents: [], disabledAtStart: [] };
  const withModel = parseServerMessage(encodeServerMessage({ type: 'settings.status', settings: { ...base, launchModel: { 'claude-code': 'fable[1m]', codex: 'Opus', nadie: 'opus' } } }));
  const older = parseServerMessage(encodeServerMessage({ type: 'settings.status', settings: base }));
  check('11.17 settings.status: lo que no sirve se descarta, y un servidor anterior no trae ninguno',
    withModel?.type === 'settings.status' && json(withModel.settings.launchModel) === '{"claude-code":"fable[1m]"}' &&
      older?.type === 'settings.status' && json(older.settings.launchModel) === '{}', json([withModel, older]));

  // Ajustes: la fila, arriba de la del esfuerzo, sale solo para la CLI instalada, prendida y con la capacidad.
  const dialog = await readFile(new URL('../../web/src/SettingsDialog.tsx', import.meta.url), 'utf8');
  check('11.18 la fila solo para las CLIs instaladas y prendidas que declaran launchModels',
    /agent\.available && !shownDisabled\.includes\(agent\.id\) && \(agent\.capabilities\.launchModels\?\.length \?\? 0\) > 0/.test(dialog));
  const modelRow = dialog.match(/id=\{`launch-model-\$\{agent\.id\}`\}[\s\S]*?<\/select>/)?.[0] ?? '';
  check('11.19 el menu se apaga donde no se pueden cambiar los ajustes del servidor, y vacio es "El de su configuracion"',
    /disabled=\{!serverEditable\}/.test(modelRow) && /<option value="">\{t\('settings\.launchModel\.cli'\)\}<\/option>/.test(modelRow) &&
      /appSettings\.setLaunchModel\(agent\.id, model\)/.test(modelRow), modelRow.slice(0, 80));
  check('11.20 la fila del modelo va arriba de la del esfuerzo',
    dialog.indexOf('launchModelAgents.map(') > 0 && dialog.indexOf('launchModelAgents.map(') < dialog.indexOf('launchEffortAgents.map('));
  const named = [];
  for (const locale of ['en', 'es', 'de', 'fr', 'pt-BR', 'ru', 'ja', 'ko', 'zh-CN']) {
    const texts = JSON.parse(await readFile(new URL(`../../web/src/i18n/locales/${locale}.json`, import.meta.url), 'utf8'));
    const own = [
      texts['settings.launchModel.hint'],
      texts['settings.launchModel.cli'],
      texts['settings.launchModel.label'],
      texts['controls.model.inUseLaunch'],
      texts['controls.model.inUseSavedLaunch'],
    ];
    if (own.some((text) => typeof text !== 'string' || /Antigravity|Claude|Codex|OpenCode|\bPi\b|\u2014/.test(text))) named.push(locale);
    if (!texts['settings.launchModel.label'].includes('{{agent}}')) named.push(`${locale} sin {{agent}}`);
    for (const key of ['controls.model.inUseLaunch', 'controls.model.inUseSavedLaunch']) {
      if (!texts[key].includes('{{model}}') || !texts[key].includes('{{launch}}')) named.push(`${locale} ${key} sin {{model}} o {{launch}}`);
    }
  }
  check('11.21 los textos no nombran ninguna CLI ni llevan guion largo, y reciben la etiqueta, el modelo y el del arranque',
    named.length === 0, json(named));
}

// --- 12. Ajustes agrupados y plegables (10-12-2026) ---------------------------------------
// Pedido del usuario: con varias CLIs instaladas, Ajustes no cabia en una laptop. Cinco
// grupos plegables y "Mas", uno abierto a la vez, y cada encabezado dice lo que tiene
// elegido: se ve todo sin abrir nada (§6.32).
{
  const { setLocale } = await import('../../web/src/i18n/index.ts');
  const groups = await import('../../web/src/settings-groups.ts');
  await setLocale('es');
  check('12.1 cinco grupos plegables, en el orden de la ventana',
    json(groups.SETTINGS_GROUPS) === json(['appearance', 'panels', 'clis', 'scheduled', 'narrator']), json(groups.SETTINGS_GROUPS));
  check('12.2 uno abierto a la vez: abrir otro pliega el abierto, y tocar el abierto lo pliega',
    groups.toggleSettingsGroup(null, 'clis') === 'clis' && groups.toggleSettingsGroup('clis', 'narrator') === 'narrator' &&
      groups.toggleSettingsGroup('clis', 'clis') === null);
  check('12.3 al abrir Ajustes: el de lo que pide atencion; si no, el ultimo que se uso; la primera vez, ninguno',
    groups.initialSettingsGroup('narrator', 'clis') === 'clis' && groups.initialSettingsGroup('narrator', null) === 'narrator' &&
      groups.initialSettingsGroup('none', null) === null);
  check('12.4 lo guardado: un grupo o "none"; otra cosa no sirve',
    groups.parseSettingsGroup('clis') === 'clis' && groups.parseSettingsGroup('none') === 'none' &&
      groups.parseSettingsGroup('more') === null && groups.parseSettingsGroup('') === null);

  check('12.5 Apariencia dice el idioma y la terminal',
    groups.appearanceSummary('dark') === 'Español · terminal oscura' && groups.appearanceSummary('follow') === 'Español · terminal como la app',
    json([groups.appearanceSummary('dark'), groups.appearanceSummary('follow')]));
  check('12.6 Paneles y consola dice los escondidos por su nombre, y la consola',
    groups.panelsSummary([], 'Automática (PowerShell 7)') === 'Todos los paneles · Automática (PowerShell 7)' &&
      groups.panelsSummary(['Memoria', 'Notas'], null) === 'Sin Memoria, Notas',
    json([groups.panelsSummary([], 'Automática (PowerShell 7)'), groups.panelsSummary(['Memoria', 'Notas'], null)]));
  check('12.7 CLIs dice cuantas se usan y lo elegido al abrir; sin ninguna instalada, nada',
    groups.clisSummary(2, 3, []) === 'En uso: 2 de 3' && groups.clisSummary(1, 1, ['Opus', 'Máximo']) === 'En uso: 1 de 1 · Opus, Máximo al abrir' &&
      groups.clisSummary(0, 0, []) === '', json([groups.clisSummary(2, 3, []), groups.clisSummary(1, 1, ['Opus', 'Máximo'])]));
  check('12.8 Mensajes programados y Narrador',
    groups.scheduledSummary(false) === 'Desactivado' && groups.scheduledSummary(true) === 'Activado' &&
      groups.narratorSummary('Sabina', 1) === 'Sabina · 1.0×');
  await setLocale('en');
  check('12.9 en el idioma de la ventana', groups.appearanceSummary('dark') === 'English · dark terminal' && groups.scheduledSummary(true) === 'On');
  await setLocale('es');

  const dialog = await readFile(new URL('../../web/src/SettingsDialog.tsx', import.meta.url), 'utf8');
  const narratorSource = await readFile(new URL('../../web/src/NarratorControls.tsx', import.meta.url), 'utf8');
  const blocks = [...dialog.matchAll(/<SettingsGroupSection\s+group="(\w+)"[\s\S]*?<\/SettingsGroupSection>/g)].map((match) => ({ group: match[1], text: match[0] }));
  const outside = blocks.reduce((rest, block) => rest.replace(block.text, ''), dialog);
  const CONTROLS = {
    appearance: ['<LocaleMenu', 'name="terminal-theme"'],
    panels: ['HIDEABLE_PANELS.map(', 'name="console-shell"'],
    clis: ['className="settings-clis"', 'id="default-agent"', 'launchModelAgents.map(', 'launchEffortAgents.map('],
    scheduled: ['appSettings.setScheduledMessages(', 'scheduledNeedsStatusLine('],
    narrator: ['<NarratorSettings'],
  };
  const misplaced = [];
  for (const [group, markers] of Object.entries(CONTROLS)) {
    for (const marker of markers) {
      const holders = blocks.filter((block) => block.text.includes(marker)).map((block) => block.group);
      if (json(holders) !== json([group]) || outside.includes(marker)) misplaced.push(`${marker} en ${json(holders)}`);
    }
  }
  check('12.10 cada control esta en un solo grupo, el suyo, y ninguno queda suelto',
    json(blocks.map((block) => block.group)) === json(groups.SETTINGS_GROUPS) && misplaced.length === 0, json([blocks.map((block) => block.group), misplaced]));
  const firstGroup = dialog.indexOf('<SettingsGroupSection');
  check('12.11 lo que pide atencion va arriba, fuera de los grupos, y el aviso de reiniciar abre las CLIs',
    firstGroup > 0 && dialog.indexOf("t('settings.cli.restart')") > 0 && dialog.indexOf("t('settings.cli.restart')") < firstGroup &&
      dialog.indexOf('appSettings.problem !== null') > 0 && dialog.indexOf('appSettings.problem !== null') < firstGroup &&
      /initialSettingsGroup\([\s\S]{0,120}restartPending \? 'clis' : null\)/.test(dialog));
  check('12.12 el grupo abierto se recuerda con las preferencias de la ventana',
    /readStored\(SETTINGS_GROUP_PREF, 'none', parseSettingsGroup\)/.test(dialog) && /writeStored\(SETTINGS_GROUP_PREF, next \?\? 'none'\)/.test(dialog));
  check('12.13 el encabezado es un boton que dice si esta abierto, y el cuerpo sale solo abierto',
    /<button[^>]*className="settings-group-header"[^>]*aria-expanded=\{open\}/.test(dialog) && /\{open && <div id=\{bodyId\}/.test(dialog));
  check('12.14 "Mas" no se pliega, y el Narrador ya no trae su propio titulo',
    outside.includes("t('settings.section.more')") && !narratorSource.includes("t('settings.section.narrator')") &&
      dialog.includes("t('settings.section.narrator')"));
  const wrong = [];
  for (const locale of ['en', 'es', 'de', 'fr', 'pt-BR', 'ru', 'ja', 'ko', 'zh-CN']) {
    const texts = JSON.parse(await readFile(new URL(`../../web/src/i18n/locales/${locale}.json`, import.meta.url), 'utf8'));
    const summaries = Object.entries(texts).filter(([key]) => key.startsWith('settings.summary.') || key === 'settings.section.panelsConsole');
    if (summaries.length !== 9 || summaries.some(([, text]) => /Antigravity|Claude|Codex|OpenCode|\bPi\b|—/.test(text))) wrong.push(locale);
    if (!texts['settings.summary.withoutPanels'].includes('{{names}}')) wrong.push(`${locale} sin {{names}}`);
    if (!texts['settings.summary.clis'].includes('{{on}}') || !texts['settings.summary.clis'].includes('{{total}}')) wrong.push(`${locale} sin {{on}} o {{total}}`);
    if (!texts['settings.summary.launch'].includes('{{choices}}')) wrong.push(`${locale} sin {{choices}}`);
  }
  check('12.15 los resumenes en los nueve idiomas, sin nombrar una CLI ni guion largo, con lo que reciben', wrong.length === 0, json(wrong));
}

// --- 13. CLI por defecto (28-12-2026) -----------------------------------------------------
{
  const warnings = [];
  const old = parseAppSettings({ version: 1, agents: { disabled: [] } }, process.platform, (w) => warnings.push(w));
  check('13.1 un settings.json de antes cae a default null sin avisar', old.agents.default === null && warnings.length === 0);
  const bad = parseAppSettings({ version: 1, agents: { default: 'gemini-cli' } }, process.platform, (w) => warnings.push(w));
  check('13.2 una CLI por defecto desconocida cae a null y avisa', bad.agents.default === null && warnings.length === 1);
  const good = parseAppSettings({ version: 1, agents: { default: 'antigravity' } }, process.platform);
  check('13.3 una CLI por defecto valida se lee', good.agents.default === 'antigravity');

  const fakeAdapter = (id, found) => ({
    id,
    label: id,
    locate: async () => (found ? { resolvedPath: `/bin/${id}`, file: `/bin/${id}`, prefixArgs: [], version: '1.0' } : null),
  });
  const registry = new AgentRegistry(
    [fakeAdapter('claude-code', true), fakeAdapter('codex', false), fakeAdapter('antigravity', true)],
    [],
    'antigravity',
  );
  await registry.locateAll();
  check('13.4 el registro usa la preferida cuando esta disponible', registry.defaultAgent() === 'antigravity');
  let notified = 0;
  const stop = registry.subscribeChanges(() => {
    notified += 1;
  });
  check('13.5 cambiar a null vuelve a la primera disponible y avisa a los oyentes',
    registry.setPreferredDefault(null) === true && registry.defaultAgent() === 'claude-code' && notified === 1);
  check('13.6 cambiar a una ausente no cambia la efectiva ni avisa',
    registry.setPreferredDefault('codex') === false && registry.defaultAgent() === 'claude-code' && notified === 1);
  check('13.7 cambiar a antigravity actualiza en caliente y avisa',
    registry.setPreferredDefault('antigravity') === true && registry.defaultAgent() === 'antigravity' && notified === 2);
  stop();

  const file = path.join(workDir, 'default-agent', 'settings.json');
  const store = new SettingsStore(file, { log: { warn: () => undefined } });
  await store.load();
  const seen = [];
  const service = new AppSettingsService({
    settings: store,
    agents: registry,
    shells: [],
    onShellChange: () => undefined,
    onDefaultAgentChange: (next) => {
      seen.push(next);
      registry.setPreferredDefault(next);
    },
  });
  await service.update({ defaultAgent: 'antigravity' });
  check('13.8 el servicio guarda la CLI por defecto y llama al callback',
    service.status().defaultAgent === 'antigravity' && json(seen) === '["antigravity"]' &&
      JSON.parse(await readFile(file, 'utf8')).agents.default === 'antigravity');
  const refused = await service.update({ defaultAgent: 'codex' }).then(() => null, (error) => error);
  check('13.9 elegir una CLI no disponible se rechaza',
    refused instanceof AppSettingsChangeError && refused.reason === 'agent-not-available' &&
      service.status().defaultAgent === 'antigravity');
  await service.update({ defaultAgent: null });
  check('13.10 volver a automatica (null) se guarda y vuelve a la primera',
    service.status().defaultAgent === null && registry.defaultAgent() === 'claude-code');

  const clientOk = parseClientMessage(JSON.stringify({ type: 'settings.update', defaultAgent: 'antigravity' }));
  const clientNull = parseClientMessage(JSON.stringify({ type: 'settings.update', defaultAgent: null }));
  const clientBad = parseClientMessage(JSON.stringify({ type: 'settings.update', defaultAgent: 'gemini-cli' }));
  check('13.11 el protocolo acepta una CLI valida o null, y rechaza una desconocida',
    clientOk?.type === 'settings.update' && clientOk.defaultAgent === 'antigravity' &&
      clientNull?.type === 'settings.update' && clientNull.defaultAgent === null &&
      clientBad === null);
  const oldServer = parseServerMessage(
    encodeServerMessage({
      type: 'settings.status',
      settings: {
        consoleShell: 'auto',
        consoleShells: [],
        shellName: null,
        disabledAgents: [],
        disabledAtStart: [],
        scheduledMessages: false,
        launchEffort: {},
        launchModel: {},
        helpOfferDismissed: false,
      },
    }),
  );
  check('13.12 un settings.status de un servidor anterior sin defaultAgent cae a null',
    oldServer?.type === 'settings.status' && oldServer.settings.defaultAgent === null);

  const { setLocale } = await import('../../web/src/i18n/index.ts');
  const groups = await import('../../web/src/settings-groups.ts');
  await setLocale('es');
  check('13.13 el resumen de CLIs muestra la elegida por defecto cuando la hay',
    groups.clisSummary(2, 3, [], 'Antigravity CLI') === 'En uso: 2 de 3 · Antigravity CLI',
    groups.clisSummary(2, 3, [], 'Antigravity CLI'));

  const badLocales = [];
  for (const locale of ['en', 'es', 'de', 'fr', 'pt-BR', 'ru', 'ja', 'ko', 'zh-CN']) {
    const texts = JSON.parse(await readFile(new URL(`../../web/src/i18n/locales/${locale}.json`, import.meta.url), 'utf8'));
    for (const key of ['settings.defaultAgent.label', 'settings.defaultAgent.auto', 'settings.defaultAgent.hint']) {
      if (typeof texts[key] !== 'string' || /Antigravity|Claude|Codex|OpenCode|\bPi\b|\u2014/.test(texts[key])) badLocales.push(`${locale}:${key}`);
    }
    if (!texts['settings.defaultAgent.auto'].includes('{{agent}}')) badLocales.push(`${locale}:placeholder`);
  }
  check('13.14 los textos de CLI por defecto en los nueve idiomas, sin nombrar CLIs ni guion largo', badLocales.length === 0, json(badLocales));
}

await rm(workDir, { recursive: true, force: true });
console.log(failures === 0 ? '\nTODO OK' : `\n${failures} FALLO(S)`);
process.exit(failures === 0 ? 0 : 1);
