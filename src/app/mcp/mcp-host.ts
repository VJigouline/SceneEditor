import type { NgxFileDropEntry } from 'ngx-file-drop';

/** What the bridge needs from the editor component, which owns the view and the file loading. */
export interface McpEditorHost {
  /** Opens files as if they were dropped; `finished` is called each time a model has loaded. */
  openEntries(entries: NgxFileDropEntry[], finished: () => void): void;
  /** Clears the scene, keeping the lights. */
  newScene(): void;
  /** Draws the view again. */
  render(): void;
}
