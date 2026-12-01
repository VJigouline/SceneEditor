import { NgZone } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import * as THREE from 'three';
import type { CommandName, LoadResult, Params, Result } from 'scene-editor-mcp/protocol';
import { ThreeSceneService } from '../three-scene.service';
import { fetchModel, type UrlFile } from '../url-loader';
import { ErrorDialogComponent } from '../user-controls/error-dialog/error-dialog.component';
import type { McpEditorHost } from './mcp-host';
import { CommandError, describe, details, findObject, transformOf, userChildren, vec } from './scene-refs';

export interface McpContext {
  scene: ThreeSceneService;
  dialog: MatDialog;
  zone: NgZone;
  host: McpEditorHost;
}

/** A result with binary parts, such as an image, sent after it. */
export interface BinaryReply<C extends CommandName> {
  result: Result<C>;
  binary: ArrayBuffer[];
}

type Handler<C extends CommandName> =
  (params: Params<C>, parts: ArrayBuffer[], ctx: McpContext) => Promise<Result<C> | BinaryReply<C>> | Result<C> | BinaryReply<C>;

/** How long a load may take before the editor gives up on it, as the bridge does. */
const LOAD_TIMEOUT = 10 * 60_000;
/** A load counts as finished once no model has finished for this long, as one drop may hold several models. */
const LOAD_SETTLE = 400;

const isVec3 = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n));

/**
 * Opens files the way a drop does, and waits until the models have loaded or the editor has
 * shown an error. Importer warnings logged meanwhile come back with the result.
 */
async function openEntries(ctx: McpContext, files: UrlFile[], replace: boolean, warnings: string[]): Promise<LoadResult> {
  if (replace) { ctx.host.newScene(); }
  const before = new Set(ctx.scene.getScene().children);
  const collected = [...warnings];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => {
    collected.push(args.map(a => a instanceof Error ? a.message : String(a)).join(' '));
    warn.apply(console, args);
  };
  try {
    await new Promise<void>((resolve, reject) => {
      let settle: ReturnType<typeof setTimeout> | undefined;
      const giveUp = setTimeout(() => finish(new CommandError('timeout', 'The model did not finish loading within 10 minutes.')), LOAD_TIMEOUT);
      const opened = ctx.dialog.afterOpened.subscribe(ref => {
        if (!(ref.componentInstance instanceof ErrorDialogComponent)) { return; }
        const data = ref.componentInstance.data;
        // The client gets the message, so the dialog needn't wait for the user.
        ref.close();
        finish(new CommandError('load_failed', [data?.title, `${data?.label ?? ''}${data?.message ?? ''}`].filter(s => s).join(': ')));
      });
      function finish(error?: Error): void {
        clearTimeout(settle);
        clearTimeout(giveUp);
        opened.unsubscribe();
        if (error) { reject(error); } else { resolve(); }
      }
      ctx.host.openEntries(ctx.scene.toUrlEntries(files), () => {
        clearTimeout(settle);
        settle = setTimeout(() => finish(), LOAD_SETTLE);
      });
    });
  } finally {
    console.warn = warn;
  }
  const added = userChildren(ctx.scene.getScene()).filter(child => !before.has(child)).map(child => describe(child, 1));
  return { added, warnings: collected };
}

const commands: { [C in CommandName]: Handler<C> } = {
  async load_url({ url, replace }, _parts, ctx) {
    if (typeof url !== 'string') { throw new CommandError('bad_params', 'url is required.'); }
    let model: Awaited<ReturnType<typeof fetchModel>>;
    try {
      model = await fetchModel(url);
    } catch (error) {
      throw new CommandError('load_failed', error instanceof TypeError
        ? `${url} could not be reached. The server may not allow other sites to read its files (CORS), or the address may be wrong.`
        : error instanceof Error ? error.message : String(error));
    }
    return openEntries(ctx, model.files, !!replace, model.warnings);
  },

  load_files({ files, replace }, parts, ctx) {
    if (!Array.isArray(files) || files.length === 0 || files.length !== parts.length) {
      throw new CommandError('bad_params', 'Each file needs its data.');
    }
    return openEntries(ctx, files.map((file, i) => ({ path: file.path, data: new Blob([parts[i]]) })), !!replace, []);
  },

  list_objects({ root, depth }, _parts, ctx) {
    const scene = ctx.scene.getScene();
    const levels = Math.min(Math.max(Math.trunc(depth ?? 2), 1), 20);
    const parent = root ? findObject(scene, root) : scene;
    return { objects: userChildren(parent).map(child => describe(child, levels)) };
  },

  get_object({ ref }, _parts, ctx) {
    return details(findObject(ctx.scene.getScene(), ref));
  },

  set_transform({ ref, position, rotation, scale, relative }, _parts, ctx) {
    const object = findObject(ctx.scene.getScene(), ref);
    for (const [name, value] of Object.entries({ position, rotation, scale })) {
      if (value !== undefined && !isVec3(value)) { throw new CommandError('bad_params', `${name} must be three numbers.`); }
    }
    const radians = rotation?.map(d => THREE.MathUtils.degToRad(d)) as [number, number, number] | undefined;
    if (relative) {
      if (position) { object.position.add(new THREE.Vector3(...position)); }
      if (radians) { object.rotation.set(object.rotation.x + radians[0], object.rotation.y + radians[1], object.rotation.z + radians[2]); }
      if (scale) { object.scale.multiply(new THREE.Vector3(...scale)); }
    } else {
      if (position) { object.position.set(...position); }
      if (radians) { object.rotation.set(...radians); }
      if (scale) { object.scale.set(...scale); }
    }
    object.updateMatrixWorld(true);
    ctx.host.render();
    return transformOf(object);
  },

  set_visible({ ref, visible }, _parts, ctx) {
    const object = findObject(ctx.scene.getScene(), ref);
    object.visible = !!visible;
    ctx.host.render();
    return { visible: object.visible };
  },

  remove_object({ ref }, _parts, ctx) {
    const object = findObject(ctx.scene.getScene(), ref);
    const removed = describe(object, 1);
    const gizmo = ctx.scene.transformControl;
    let attached = gizmo?.object;
    while (attached && attached !== object) { attached = attached.parent; }
    if (attached) { gizmo.detach(); }
    object.removeFromParent();
    ctx.host.render();
    return { removed };
  },

  fit_view({ ref }, _parts, ctx) {
    const box = ref ? new THREE.Box3().setFromObject(findObject(ctx.scene.getScene(), ref), true) : ctx.scene.getSceneBox();
    if (box.isEmpty()) { throw new CommandError('not_found', 'There is nothing with extent to fit.'); }
    ctx.scene.rescaleScene(null, box);
    ctx.host.render();
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    return { center: vec(sphere.center), radius: Math.round(sphere.radius * 1e6) / 1e6 };
  },

  async screenshot({ width, format }, _parts, ctx) {
    const renderer = ctx.scene.renderer;
    if (!renderer) { throw new CommandError('internal', 'The 3D view is not ready yet.'); }
    const source = renderer.domElement;
    if (ctx.scene.camera.top <= 0 || source.clientHeight === 0) {
      throw new CommandError('internal', 'The 3D view has no size: the browser window may be minimised or hidden. Ask the user to show it.');
    }
    const target = Math.round(Math.min(Math.max(width ?? Math.min(source.width, 1024), 64), 1600));
    const height = Math.max(1, Math.round(source.height * target / source.width));
    const mimeType = format === 'jpeg' ? 'image/jpeg' : 'image/png';
    const canvas = document.createElement('canvas');
    canvas.width = target;
    canvas.height = height;
    const g = canvas.getContext('2d');
    // The view's canvas is transparent over a CSS gradient; paint that gradient under the model.
    const background = g.createLinearGradient(target, 0, 0, height);
    background.addColorStop(0, 'rgb(100, 149, 237)');
    background.addColorStop(1, 'rgb(255, 255, 255)');
    g.fillStyle = background;
    g.fillRect(0, 0, target, height);
    // WebGL clears its canvas once the frame is shown, so draw and copy it in the same task.
    renderer.render(ctx.scene.getScene(), ctx.scene.camera);
    g.drawImage(source, 0, 0, target, height);
    // Put back the ray traced view, if that was showing.
    ctx.host.render();
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mimeType, 0.9));
    if (!blob) { throw new CommandError('internal', 'The image could not be made.'); }
    return { result: { mimeType, width: target, height }, binary: [await blob.arrayBuffer()] };
  },
};

/** Runs a command against the scene. */
export function runCommand(command: string, params: unknown, parts: ArrayBuffer[], ctx: McpContext):
    Promise<Result<CommandName> | BinaryReply<CommandName>> {
  const handler = (commands as Record<string, Handler<CommandName>>)[command];
  if (!handler) { return Promise.reject(new CommandError('unknown_command', `SceneEditor doesn't know ${command}. Reload it to update it.`)); }
  return Promise.resolve().then(() => handler((params ?? {}) as Params<CommandName>, parts, ctx));
}
