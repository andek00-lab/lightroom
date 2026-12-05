import {
  McpBridgeCommandRequest,
  McpBridgeCommandResponse,
} from '../shared/mcpContract';
import { CommandExecutionError, LuminaCommandEngine } from './commandEngine';

export interface McpBridgeRuntimeStatus {
  bridgeEnabled: boolean;
  connectedClients: number;
  boundPort: number;
  host: string;
  discoveryPath: string;
  bridgeUrl: string;
}

export class McpBridgeClient {
  private eventSource: EventSource | null = null;
  private readonly clientId: string;
  private readonly engine: LuminaCommandEngine;
  private readonly inFlightControllers = new Map<string, AbortController>();
  private readonly onStatusChange?: (status: McpBridgeRuntimeStatus) => void;

  constructor(
    engine: LuminaCommandEngine,
    onStatusChange?: (status: McpBridgeRuntimeStatus) => void
  ) {
    this.engine = engine;
    this.onStatusChange = onStatusChange;
    this.clientId = `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  }

  async syncEnabled(enabled: boolean): Promise<McpBridgeRuntimeStatus | null> {
    try {
      const res = await fetch('/api/mcp/ui/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      if (!res.ok) return null;
      const status = (await res.json()) as McpBridgeRuntimeStatus;
      this.onStatusChange?.(status);

      if (enabled) {
        this.connectStream();
      } else {
        this.disconnectStream();
      }
      return status;
    } catch {
      return null;
    }
  }

  async refreshStatus(): Promise<McpBridgeRuntimeStatus | null> {
    try {
      const res = await fetch('/api/mcp/ui/status');
      if (!res.ok) return null;
      const status = (await res.json()) as McpBridgeRuntimeStatus;
      this.onStatusChange?.(status);
      return status;
    } catch {
      return null;
    }
  }

  connectStream(): void {
    if (this.eventSource) return;
    const es = new EventSource(`/api/mcp/ui/stream?clientId=${encodeURIComponent(this.clientId)}`);
    this.eventSource = es;

    es.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data) as
          | { type: 'connected'; clientId: string; bridgeEnabled: boolean }
          | ({ type: 'command' } & McpBridgeCommandRequest)
          | { type: 'cancel'; requestId: string };

        if (msg.type === 'connected') {
          this.refreshStatus();
          return;
        }
        if (msg.type === 'cancel') {
          const ctrl = this.inFlightControllers.get(msg.requestId);
          if (ctrl) {
            ctrl.abort();
            this.inFlightControllers.delete(msg.requestId);
          }
          return;
        }
        if (msg.type === 'command') {
          void this.handleIncomingCommand(msg);
        }
      } catch {
        // ignore malformed SSE event
      }
    };

    es.onerror = () => {
      // Browser EventSource reconnects automatically unless closed by disconnectStream()
    };
  }

  disconnectStream(): void {
    for (const ctrl of this.inFlightControllers.values()) {
      ctrl.abort();
    }
    this.inFlightControllers.clear();
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
  }

  private async handleIncomingCommand(req: McpBridgeCommandRequest): Promise<void> {
    const controller = new AbortController();
    this.inFlightControllers.set(req.requestId, controller);
    const started = performance.now();

    let response: McpBridgeCommandResponse;
    try {
      const exec = await this.engine.execute(req.tool, req.args, {
        source: 'mcp',
        actor: req.actor || 'Klient MCP',
        signal: controller.signal,
      });
      response = {
        requestId: req.requestId,
        ok: true,
        result: exec.result,
        durationMs: exec.durationMs,
      };
    } catch (err) {
      const cmdErr =
        err instanceof CommandExecutionError
          ? err
          : new CommandExecutionError(
              'EXECUTION_ERROR',
              err instanceof Error ? err.message : 'Błąd wykonania polecenia MCP.'
            );
      response = {
        requestId: req.requestId,
        ok: false,
        error: {
          code: cmdErr.code,
          message: cmdErr.message,
          details: cmdErr.details,
        },
        durationMs: Math.max(0, Math.round(performance.now() - started)),
      };
    } finally {
      this.inFlightControllers.delete(req.requestId);
    }

    try {
      await fetch('/api/mcp/ui/result', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(response),
      });
    } catch {
      // ignore delivery failure if server shut down
    }
  }
}
