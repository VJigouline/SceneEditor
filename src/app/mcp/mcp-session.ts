import {
  PROTOCOL_VERSION,
  type BridgeMessage,
  type ByeMessage,
  type CallMessage,
  type EditorMessage,
  type ErrorCode,
} from 'scene-editor-mcp/protocol';
import { McpBanner } from './mcp-banner';
import { runCommand, type BinaryReply, type McpContext } from './mcp-commands';
import { CommandError } from './scene-refs';

/** How long the editor keeps trying to reach a bridge that isn't answering. */
const RETRY_FOR = 60_000;

/** The editor's connection to a scene-editor-mcp bridge: pairs, then runs its commands one at a time. */
export class McpSession {
  private socket?: WebSocket;
  private readonly banner: McpBanner;
  private queue: Promise<void> = Promise.resolve();
  private incoming?: { message: CallMessage; parts: ArrayBuffer[] };
  private paired = false;
  private stopped = false;
  private firstAttempt = Date.now();
  private delay = 1000;
  private bye?: ByeMessage;

  constructor(private readonly port: number, private readonly token: string, private readonly ctx: McpContext) {
    this.banner = new McpBanner(() => this.disconnect());
    this.connect();
  }

  /** Ends the connection for good, at the user's request. */
  disconnect(): void {
    this.stopped = true;
    this.send({ type: 'bye', reason: 'disconnected', message: 'The user disconnected SceneEditor' });
    this.socket?.close();
    this.banner.show('closed', 'Disconnected from the AI assistant.');
  }

  private connect(): void {
    this.banner.show('connecting', `Connecting to the AI assistant on port ${this.port}…`);
    this.bye = undefined;
    const socket = new WebSocket(`ws://127.0.0.1:${this.port}`);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    socket.onopen = () => this.send({
      type: 'hello', token: this.token, protocol: PROTOCOL_VERSION, url: window.location.origin + window.location.pathname,
    });
    socket.onmessage = event => this.onMessage(event.data);
    socket.onclose = () => this.onClose(socket);
  }

  private onClose(socket: WebSocket): void {
    if (this.socket !== socket) { return; }
    const wasPaired = this.paired;
    this.paired = false;
    this.incoming = undefined;
    if (this.stopped) { return; }
    if (this.bye) {
      // The bridge refused or replaced this editor; trying again would give the same answer.
      this.stopped = true;
      this.banner.show('closed', this.bye.reason === 'replaced'
        ? 'Another SceneEditor window is now connected to the AI assistant.'
        : `The AI assistant's bridge refused the connection: ${this.bye.message ?? this.bye.reason}`);
      return;
    }
    if (wasPaired) {
      // The bridge stopped; it may come back, as when the client restarts it.
      this.firstAttempt = Date.now();
      this.delay = 1000;
    }
    if (Date.now() - this.firstAttempt > RETRY_FOR) {
      this.stopped = true;
      this.banner.show('closed', `The AI assistant's bridge isn't answering on port ${this.port}. Open the link it gives again.`);
      return;
    }
    this.banner.show('connecting', `Waiting for the AI assistant on port ${this.port}…`);
    setTimeout(() => { if (!this.stopped) { this.connect(); } }, this.delay);
    this.delay = Math.min(this.delay * 2, 8000);
  }

  private onMessage(data: string | ArrayBuffer): void {
    if (data instanceof ArrayBuffer) {
      const incoming = this.incoming;
      if (!incoming) { return; }
      incoming.parts.push(data);
      if (incoming.parts.length === incoming.message.binaryParts) {
        this.incoming = undefined;
        this.enqueue(incoming.message, incoming.parts);
      }
      return;
    }
    let message: BridgeMessage;
    try {
      message = JSON.parse(data) as BridgeMessage;
    } catch {
      return;
    }
    switch (message.type) {
      case 'welcome':
        this.paired = true;
        this.banner.show('connected', 'Controlled by an AI assistant');
        break;
      case 'bye':
        this.bye = message;
        break;
      case 'call':
        if ((message.binaryParts ?? 0) > 0) {
          this.incoming = { message, parts: [] };
        } else {
          this.enqueue(message, []);
        }
        break;
    }
  }

  /** Commands run one at a time, as the editor's services expect a single user. */
  private enqueue(call: CallMessage, parts: ArrayBuffer[]): void {
    this.queue = this.queue.then(() => this.run(call, parts));
  }

  private async run(call: CallMessage, parts: ArrayBuffer[]): Promise<void> {
    try {
      const reply = await this.ctx.zone.run(() => runCommand(call.command, call.params, parts, this.ctx));
      if (isBinary(reply)) {
        this.send({ type: 'result', id: call.id, result: reply.result, binaryParts: reply.binary.length });
        for (const part of reply.binary) { this.socket?.send(part); }
      } else {
        this.send({ type: 'result', id: call.id, result: reply });
      }
    } catch (error) {
      const code: ErrorCode = error instanceof CommandError ? error.code : 'internal';
      const message = error instanceof Error ? error.message : String(error);
      if (code === 'internal') { console.error(`AI assistant command ${call.command} failed:`, error); }
      this.send({ type: 'error', id: call.id, code, message });
    }
  }

  private send(message: EditorMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) { this.socket.send(JSON.stringify(message)); }
  }
}

function isBinary(reply: unknown): reply is BinaryReply<never> {
  return !!reply && typeof reply === 'object' && 'binary' in reply && Array.isArray((reply as BinaryReply<never>).binary);
}
