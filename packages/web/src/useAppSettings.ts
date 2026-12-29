/**
 * Lo que Ajustes lee y cambia del servidor (Hito 41, §6.32): con que consola
 * abre una nueva, que CLIs no se usan y, desde el hito 60, con que esfuerzo se
 * abre cada CLI que lo acepta al arrancar (§4.8.2); desde el 61, tambien con
 * que modelo empiezan sus conversaciones nuevas (§4.8.3).
 *
 * Como el acceso remoto: el estado es uno solo y lo manda el servidor —al
 * conectar y en cada cambio (`settings.status`)—. Un servidor anterior no lo
 * manda, y Ajustes muestra solo lo que es de la ventana.
 *
 * Un cambio que el servidor no acepto —una consola que ya no esta, un disco que
 * no deja escribir— llega como `settings-failed` y queda en `problem`.
 */

import { useCallback, useEffect, useState } from 'react';
import type { AgentId, AppSettingsStatus, ConsoleShellId, PermissionMode, ServerMessage } from '@agent-workbench/shared';
import type { AgentConnection } from './connection.js';
import { serverTextMessage } from './i18n/server-text.js';

export interface AppSettingsApi {
  /** null hasta el primer `settings.status`: un servidor anterior al Hito 41. */
  status: AppSettingsStatus | null;
  problem: string | null;
  setConsoleShell: (shell: ConsoleShellId) => void;
  setDisabledAgents: (agents: AgentId[]) => void;
  /** Hito 51: encender o apagar "Mensajes programados". */
  setScheduledMessages: (enabled: boolean) => void;
  /** Hito 60: el esfuerzo al abrir de una CLI; null vuelve a "el de su configuracion". */
  setLaunchEffort: (agent: AgentId, effort: string | null) => void;
  /** Hito 61: el modelo al abrir de una CLI; null vuelve a "el de su configuracion". */
  setLaunchModel: (agent: AgentId, model: string | null) => void;
  /** Hito 68: el modo de permiso al abrir de una CLI; null vuelve al por defecto. */
  setLaunchMode: (agent: AgentId, mode: PermissionMode | null) => void;
  /** CLI por defecto; null vuelve a la automatica. */
  setDefaultAgent: (agent: AgentId | null) => void;
  dismissProblem: () => void;
  /** Hito 66 (§6.41): no volver a ofrecer el proyecto de ayuda, en ninguna ventana (E10). */
  dismissHelpOffer: () => void;
}

export function useAppSettings(connection: AgentConnection): AppSettingsApi {
  const [status, setStatus] = useState<AppSettingsStatus | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(
    () =>
      connection.onMessage((message: ServerMessage) => {
        switch (message.type) {
          case 'settings.status':
            setStatus(message.settings);
            setProblem(null);
            break;
          case 'error':
            if (message.code !== 'settings-failed') break;
            setProblem(serverTextMessage(message.text));
            if (message.detail !== undefined) console.error('[servidor]', message.detail);
            break;
          default:
            break;
        }
      }),
    [connection],
  );

  const setConsoleShell = useCallback(
    (shell: ConsoleShellId) => connection.send({ type: 'settings.update', consoleShell: shell }),
    [connection],
  );
  const setDisabledAgents = useCallback(
    (agents: AgentId[]) => connection.send({ type: 'settings.update', disabledAgents: agents }),
    [connection],
  );
  const setScheduledMessages = useCallback(
    (enabled: boolean) => connection.send({ type: 'settings.update', scheduledMessages: enabled }),
    [connection],
  );
  const setLaunchEffort = useCallback(
    (agent: AgentId, effort: string | null) => connection.send({ type: 'settings.update', launchEffort: { agent, effort } }),
    [connection],
  );
  const setLaunchModel = useCallback(
    (agent: AgentId, model: string | null) => connection.send({ type: 'settings.update', launchModel: { agent, model } }),
    [connection],
  );
  const setLaunchMode = useCallback(
    (agent: AgentId, mode: PermissionMode | null) => connection.send({ type: 'settings.update', launchMode: { agent, mode } }),
    [connection],
  );
  const setDefaultAgent = useCallback(
    (agent: AgentId | null) => connection.send({ type: 'settings.update', defaultAgent: agent }),
    [connection],
  );
  const dismissProblem = useCallback(() => setProblem(null), []);
  // Por su mensaje y no por `settings.update`: la oferta sale tambien en el telefono, que no cambia Ajustes.
  const dismissHelpOffer = useCallback(() => connection.send({ type: 'help.dismiss' }), [connection]);

  return {
    status,
    problem,
    setConsoleShell,
    setDisabledAgents,
    setScheduledMessages,
    setLaunchEffort,
    setLaunchModel,
    setLaunchMode,
    setDefaultAgent,
    dismissProblem,
    dismissHelpOffer,
  };
}
