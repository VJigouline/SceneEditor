import { Component, OnInit, Input, ViewChild, AfterViewInit, ElementRef, HostListener } from '@angular/core';
import { Material } from '../materials/material';
import { SceneViewComponent } from '../scene-view/scene-view.component';
import { NgxFileDropEntry, FileSystemFileEntry, FileSystemDirectoryEntry } from 'ngx-file-drop';
import { ThreeSceneService } from '../three-scene.service';
import { ResizedEvent } from '../user-controls/resized/resized.directive';
import { LightsLibraryEditorComponent } from '../lights-library-editor/lights-library-editor.component';
import { Light } from '../lights/light';
import { MatTabChangeEvent } from '@angular/material/tabs';
import { MaterialsLibraryEditorComponent } from '../materials-library-editor/materials-library-editor.component';
import { NgxSpinnerService } from 'ngx-spinner';
import { RaytraceService } from '../raytracer/raytrace.service';
import { MatDialog } from '@angular/material/dialog';
import { ErrorDialogComponent } from '../user-controls/error-dialog/error-dialog.component';
import { fetchModel } from '../url-loader';
import { McpBridgeService } from '../mcp/mcp-bridge.service';
import type { McpEditorHost } from '../mcp/mcp-host';

@Component({
  standalone: false,
  selector: 'app-scene-editor',
  templateUrl: './scene-editor.component.html',
  styleUrls: ['./scene-editor.component.scss']
})
export class SceneEditorComponent implements OnInit, AfterViewInit {

  @Input() Width: number;
  @Input() Height: number;

  // The Model tab is hidden for now; set to true to bring it back.
  showModelTab = false;

  ViewHeight = 100;
  ViewWidth = 100;

  @ViewChild('ThreeJSView')
  private threeView: SceneViewComponent;
  @ViewChild('LightsLibraryEditor')
  private lightsLirbaryEditor: LightsLibraryEditorComponent;
  @ViewChild('MaterialEditor')
  private materialEditor: MaterialsLibraryEditorComponent;

  constructor(
    private sceneService: ThreeSceneService,
    private elRef: ElementRef,
    private spinner : NgxSpinnerService,
    private raytrace: RaytraceService,
    private dialog: MatDialog,
    private mcp: McpBridgeService,
    ) { }

  /** Z switches between the three.js view and the ray traced view, as in Blender. */
  @HostListener('document:keydown', ['$event'])
  public onKeyDown(event: KeyboardEvent): void {
    this.raytrace.handleShortcut(event);
  }

  ngOnInit() {
    this.Width = this.elRef.nativeElement.width;
    this.Height = this.elRef.nativeElement.height;
  }

  public onResized(event: ResizedEvent): void {
    // console.log(`editor OnResize. New width: ${event.newWidth}, new height: ${event.newHeight}`);
    this.Width = event.newWidth;
    this.Height = event.newHeight;
    this.threeView.AreaHeight = event.newHeight;
    this.threeView.setCameraSize(this.threeView.AreaWidth, this.threeView.AreaHeight);
    this.sceneService.renderer.setSize(this.threeView.AreaWidth, this.threeView.AreaHeight - 4);
    this.raytrace.setViewSize(this.threeView.AreaWidth, this.threeView.AreaHeight - 4);
    // Resizing the canvas clears it.
    this.threeView.Render();
  }

  public onEditorResized(event: ResizedEvent): void {
    this.materialEditor.onEditorResized(event);
  }

  ngAfterViewInit(): void {
    this.Width = this.elRef.nativeElement.width;
    this.Height = this.elRef.nativeElement.height;
    // A link such as ?url=https://example.com/model.glb opens that model.
    const url = new URLSearchParams(window.location.search).get('url');
    if (url) { setTimeout(() => this.onUrlOpened(url)); }
    // A link such as #mcp=7777:<token>, from scene-editor-mcp, lets an AI assistant drive the editor.
    this.mcp.start(this.mcpHost);
  }

  /** What the AI assistant bridge uses to open files and redraw. */
  private readonly mcpHost: McpEditorHost = {
    openEntries: (entries, finished) => {
      const files = this.readLibraries(entries);
      if (files.length === 0) { finished(); return; }
      this.sceneService.addFiles(files, () => {
        this.ResetScene();
        finished();
      });
    },
    newScene: () => this.onSceneChange('new'),
    render: () => this.threeView.Render(),
  };

  onMaterialChange(material: Material) {
    if (!this.threeView) { return; }
    this.threeView.Render();
  }

  public dropped(files: NgxFileDropEntry[]) {
    this.sceneService.addFiles(this.readLibraries(files), this.ResetScene.bind(this));
  }

  public onFilesOpened(files: File[]): void {
    this.dropped(this.sceneService.toFileEntries(files));
  }

  /** Reads a model from the internet, with the files beside it that it references. */
  public onUrlOpened(url: string): Promise<void> {
    this.spinner.show();
    return fetchModel(url)
      .then(model => {
        for (const warning of model.warnings) { console.warn(warning); }
        // Loading shows the spinner again when it starts, and hides it when it ends.
        this.spinner.hide();
        this.dropped(this.sceneService.toUrlEntries(model.files));
      })
      .catch(error => {
        this.spinner.hide();
        const message = error instanceof TypeError
          ? `${url} could not be reached. The server may not allow other sites to read its files (CORS), or the address may be wrong.`
          : error instanceof Error ? error.message : String(error);
        this.dialog.open(ErrorDialogComponent, {
          width: '350px',
          data: { title: 'Failure', label: 'The model cannot be opened: ', message, close: true }
        });
      });
  }

  private readLibraries(files: NgxFileDropEntry[]): NgxFileDropEntry[] {
    const ret = new Array<NgxFileDropEntry>();

    for (const f of files) {
      if (f.fileEntry.isFile) {
        const fileExtension = f.relativePath.split('.').pop().toLocaleLowerCase();
        switch (fileExtension) {
          case 'matlib':
            (f.fileEntry as FileSystemFileEntry).file((file: File) => {
              this.materialEditor.importLibrary(file);
            });
            break;
          case 'ltslib':
            (f.fileEntry as FileSystemFileEntry).file((file: File) => {
              this.lightsLirbaryEditor.importLibrary(file);
            });
            break;
          default:
            ret.push(f);
            break;
        }
      } else {
        ret.push(f);
      }
    }

    return ret;
  }

  public fileOver(event) {
    console.log(event);
  }

  public fileLeave(event) {
    console.log(event);
  }

  public onSceneChange(op: string) {
    switch (op) {
      case 'new':
          this.threeView.newScene();
          this.threeView.Render();
          break;
      case 'update':
        this.threeView.UpdateScene();
        break;
    }
  }

  public ResetScene(): void {
    this.sceneService.rescaleScene();
    this.threeView.Render();
    this.materialEditor.setHoverControl(true);
    this.spinner.hide();
  }

  public onLightChanged(light: Light): void {
    if (this.materialEditor) { this.materialEditor.onLightsChanged(); }
    if (!this.threeView) { return; }
    this.threeView.Render();
  }

  public onSelectedTabChange(event: MatTabChangeEvent): void {
    const label = event.tab.textLabel;
    this.lightsLirbaryEditor.onSelectedTabChange(label === 'Lights');
    this.materialEditor.onSelectedTabChange(label === 'Materials');
  }
}
