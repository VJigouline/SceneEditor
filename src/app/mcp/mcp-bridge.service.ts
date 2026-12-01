import { Injectable, NgZone } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { parseEditorLink } from 'scene-editor-mcp/protocol';
import { ThreeSceneService } from '../three-scene.service';
import type { McpEditorHost } from './mcp-host';

/**
 * Connects the editor to a scene-editor-mcp bridge when the page was opened with its link,
 * such as `#mcp=7777:3f9c…`, so an AI client can drive the editor. The rest of the bridge code
 * loads only then.
 */
@Injectable({ providedIn: 'root' })
export class McpBridgeService {
  private session?: { disconnect(): void };

  constructor(private scene: ThreeSceneService, private dialog: MatDialog, private zone: NgZone) {}

  start(host: McpEditorHost): void {
    const link = parseEditorLink(window.location.hash);
    if (!link || this.session) { return; }
    // Take the token out of the address bar, so it isn't bookmarked or shared.
    history.replaceState(history.state, '', window.location.pathname + window.location.search);
    import('./mcp-session')
      .then(({ McpSession }) => this.zone.runOutsideAngular(() => {
        this.session = new McpSession(link.port, link.token, { scene: this.scene, dialog: this.dialog, zone: this.zone, host });
      }))
      .catch(error => console.error('The AI assistant bridge could not start:', error));
  }
}
