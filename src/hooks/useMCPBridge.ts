import { useEffect } from 'react';
import { getStoredAuthToken } from '../utils/apiClient';
import { tabSession } from '../utils/tabSession';
import { createEtchMachineHandlers, setCurrentDocument } from '../utils/machineMcp';
import { useStore } from '../store/useStore';
import { jobTools } from '../utils/tooling';
import {
  asNonEmptyString,
  asRecord,
  type MCPHandler,
  type MCPMessage,
  type MCPResult,
} from './mcp/types';
import { documentHandlers } from './mcp/documentHandlers';
import { elementHandlers } from './mcp/elementHandlers';
import { combineHandlers } from './mcp/combineHandler';
import { sheetAndPresetHandlers } from './mcp/sheetAndPresetHandlers';
import { generatorHandlers } from './mcp/generatorHandlers';

export type { MCPHandler, MCPMessage, MCPResult };

/*
 * The machine commands, shared with Volt and Mesh.
 *
 * Built once, outside the handler, because the gate they check has to be the
 * same object the navbar's arm button toggles.
 *
 * Everything that can move an axis goes through that gate: a person clicks
 * "Allow Claude to move this machine" in the app, once, and the agent works
 * inside that window. Reading state, trimming a running cut, pausing,
 * cancelling and e-stopping are all ungated — refusing a stop would be worse
 * than having no gate at all.
 */
const machineHandlers = createEtchMachineHandlers();

/**
 * Typed handler registry for every non-machine MCP command.
 *
 * Organized by domain under `src/hooks/mcp/` so each command's validation and
 * store mutation lives beside its peers, and `SWITCH_COMMANDS` is derived
 * directly from this map so `LIST_COMMANDS` can never drift out of sync.
 */
export const COMMAND_HANDLERS: Readonly<Record<string, MCPHandler>> = {
  ...documentHandlers,
  ...elementHandlers,
  ...combineHandlers,
  ...sheetAndPresetHandlers,
  ...generatorHandlers,
};

/** Every non-machine command name answered by `handleMCPCommand`. */
export const SWITCH_COMMANDS: readonly string[] = Object.keys(COMMAND_HANDLERS);

/** Every command this tab takes: the registered ones, the machine ones, and this one. */
export function listCommands(): string[] {
  return [...new Set([...SWITCH_COMMANDS, ...Object.keys(machineHandlers), 'LIST_COMMANDS'])].sort();
}

/*
 * Which TAB this is, sent with the HELLO. Several tabs of one app all connect
 * to the one hub, and without a name for each the hub lists them as "unknown
 * (old client)" and cannot address one: an agent's command goes to whichever
 * connected last, and a document built in one tab is not there when the next
 * command lands in another. Same fields, same shape as Mesh's.
 */
export function tabIdentity(): { sessionId: string; label: string; href: string; startedAt: number } {
  const { id, startedAt } = tabSession();
  const href = typeof location !== 'undefined' ? location.href : '';
  const port = typeof location !== 'undefined' ? location.port : '';
  return { sessionId: id, label: `Etch :${port} ${id.slice(4)}`, href, startedAt };
}

/**
 * One MCP command, applied to the store.
 *
 * Deliberately outside the hook: it touches nothing but the store and the
 * utilities, so keeping it in the effect's closure bought nothing and cost the
 * whole agent-facing surface its tests. Agents drive Etch through here, and a
 * command that silently stops working is one nobody notices until a job comes
 * out wrong.
 */
export async function handleMCPCommand(cmd: string, msg: MCPMessage): Promise<MCPResult> {
  const store = useStore.getState();

  // The machine handlers outlive any one call, so they are pointed at the
  // document this one is answering about rather than closing over a stale one.
  setCurrentDocument(
    store.document,
    jobTools(store.document, store.cncTools),
    store.bedProbeGrid,
    store.setBedProbeGrid
  );

  // Route lowercase machine aliases (e.g. `etch_machine_trim`, `etch_machine_status`)
  // through the shared `machineHandlers` so ArmingGate and safety checks always run.
  const machineCmd = cmd.startsWith('etch_machine_') ? cmd.slice('etch_'.length).toUpperCase() : cmd;
  const machineHandler = machineHandlers[machineCmd];
  if (machineHandler) {
    try {
      return (await machineHandler(msg ?? {})) as MCPResult;
    } catch (e) {
      // Returned rather than thrown: a refusal is an answer the agent has to
      // read and act on — arm the machine, open a document, re-zero — and an
      // exception here would surface as a bridge fault instead.
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  // Ahead of the registry so it is not one of its entries: the list is of them.
  if (cmd === 'LIST_COMMANDS') {
    return { ok: true, commands: listCommands() };
  }

  const handler = Object.prototype.hasOwnProperty.call(COMMAND_HANDLERS, cmd)
    ? COMMAND_HANDLERS[cmd]
    : undefined;
  if (!handler) {
    return {
      ok: false,
      error: `Unknown MCP command: ${cmd}. LIST_COMMANDS names every command this app takes.`,
    };
  }
  return handler(msg, store);
}

export function useMCPBridge() {
  useEffect(() => {
    // The MCP hub is a separate local process (physbox_mcp) listening on 3142,
    // not the Vite dev server: the browser dials the hub directly and announces
    // itself with HELLO, exactly as Mesh does. Deliberately not dev-gated — the
    // hub runs on the user's own machine, so the hosted build reaches it too.
    // ws://localhost is exempt from mixed-content blocking because localhost is
    // a potentially trustworthy origin, which is why this works from https.
    // (The old dev-only guard was needed when this URL came from location.host:
    // a hosted page's failed upgrade was answered by our own nginx with
    // index.html, and the retry re-requested it forever. An absolute localhost
    // URL just fails to connect and retries quietly, exactly as Mesh does.)

    let ws: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let dead = false;

    function connect() {
      if (dead) return;
      const params = new URLSearchParams(location.search);
      const rawPort = params.get('mcpPort');
      const parsedPort = rawPort && /^\d+$/.test(rawPort) ? Number(rawPort) : 3142;
      const wsPort = parsedPort >= 1024 && parsedPort <= 65535 ? parsedPort : 3142;
      const socket = new WebSocket(`ws://localhost:${wsPort}`);
      ws = socket;

      socket.onopen = () => {
        /*
         * The handshake also offers this tab's session, as a fallback
         * credential for the MCP server's cloud tools — the ones that read the
         * run archive over HTTPS rather than driving this tab. It means an
         * agent can answer a question about last month's job with no setup at
         * all, as long as the app is open.
         *
         * The server treats it as a last resort behind PHYSBOX_API_TOKEN and its
         * config file, because this socket has no origin check. It is localhost
         * only, and the server binds loopback.
         */
        socket.send(
          JSON.stringify({
            event: 'HELLO',
            app: 'etch',
            port: location.port,
            token: getStoredAuthToken() ?? undefined,
            ...tabIdentity(),
          })
        );
      };

      socket.onmessage = async (event) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(event.data));
        } catch {
          return;
        }
        const msg = asRecord(parsed);
        if (!msg) return;
        const cmd = asNonEmptyString(msg.command) ?? asNonEmptyString(msg.cmd);
        const id = msg.id ?? msg.reqId;
        if (!cmd) return;

        // Raised before the command runs and lowered in `finally`, so the
        // status pill is up for exactly as long as work is actually happening
        // — including the slow ones (a toolpath plan, an image trace) where
        // the canvas would otherwise just sit there looking idle.
        useStore.getState().incrementMcpActive();

        // Still on it, every 2 s: the hub waits as long as these keep coming,
        // so a long command (a toolpath plan, an image trace) is not reported
        // as timed out while it runs, and a tab that has died still is.
        const working = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ event: 'WORKING', cmd, id }));
          }
        }, 2000);

        // The hub keys pending requests off `id` and reads the payload out of
        // `data`, so the reply has to be wrapped rather than spread flat.
        try {
          const data = await handleMCPCommand(cmd, msg);
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ event: 'RESULT', cmd, id, data }));
          }
        } catch (err) {
          console.error('[MCP Bridge] Command error:', err);
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ event: 'ERROR', cmd, id, error: String(err) }));
          }
        } finally {
          clearInterval(working);
          useStore.getState().decrementMcpActive();
        }
      };

      socket.onclose = () => {
        if (!dead && ws === socket) {
          retryTimer = setTimeout(connect, 2000);
        }
      };

      socket.onerror = () => {
        socket.close();
      };
    }

    connect();

    return () => {
      dead = true;
      if (retryTimer) clearTimeout(retryTimer);
      ws?.close();
      // Nothing can reply for a command once the bridge is gone, so don't leave
      // its pill behind (a dev-time remount would otherwise strand it).
      useStore.getState().resetMcpActive();
    };
  }, []);
}
