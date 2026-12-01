import * as THREE from 'three';
import type { ErrorCode, ObjectDetails, ObjectNode, ObjectRef, Transform, Vec3 } from 'scene-editor-mcp/protocol';
import { isEditorHelper } from '../scene-saver/scene-saver.component';

/** A command that can't be carried out, with the code the bridge passes on. */
export class CommandError extends Error {
  constructor(public readonly code: ErrorCode, message: string) {
    super(message);
  }
}

/** The empty objects directional and spot lights aim at, which the editor adds beside them. */
function lightTargets(object: THREE.Object3D): Set<THREE.Object3D> {
  let root = object;
  while (root.parent) { root = root.parent; }
  const targets = new Set<THREE.Object3D>();
  root.traverse(o => {
    const target = (o as THREE.DirectionalLight).target;
    if ((o as THREE.Light).isLight && target) { targets.add(target); }
  });
  return targets;
}

/** An object's own children, without the editor's gizmo, helpers and light targets. */
export function userChildren(object: THREE.Object3D): THREE.Object3D[] {
  const targets = lightTargets(object);
  return object.children.filter(child => !isEditorHelper(child) && !(targets.has(child) && child.children.length === 0));
}

/**
 * One step of an object's path: its name, or `#n`, its place among its parent's children, when
 * it has no name or shares it with a sibling.
 */
function segment(object: THREE.Object3D): string {
  const siblings = object.parent ? userChildren(object.parent) : [object];
  const named = object.name && !object.name.includes('/') && !object.name.startsWith('#') &&
    siblings.filter(s => s.name === object.name).length === 1;
  return named ? object.name : `#${siblings.indexOf(object)}`;
}

/** The names from the scene down to `object`, such as `Duck/#0`. */
export function objectPath(object: THREE.Object3D): string {
  const parts: string[] = [];
  for (let o = object; o.parent; o = o.parent) { parts.unshift(segment(o)); }
  return parts.join('/');
}

/** Finds the object a reference names, or explains why it can't. */
export function findObject(scene: THREE.Scene, ref: ObjectRef): THREE.Object3D {
  if (!ref || typeof ref !== 'object') { throw new CommandError('bad_params', 'An object reference is { uuid }, { name } or { path }.'); }
  if ('uuid' in ref) {
    const object = scene.getObjectByProperty('uuid', ref.uuid);
    if (!object || object === scene || isEditorHelper(object)) { throw new CommandError('not_found', `No object has uuid ${ref.uuid}.`); }
    return object;
  }
  if ('name' in ref) {
    const found: THREE.Object3D[] = [];
    scene.traverse(o => { if (o !== scene && o.name === ref.name && !isEditorHelper(o)) { found.push(o); } });
    if (found.length === 0) { throw new CommandError('not_found', `No object is named ${ref.name}.`); }
    if (found.length > 1) {
      const paths = found.slice(0, 5).map(objectPath).join(', ');
      throw new CommandError('ambiguous', `${found.length} objects are named ${ref.name}: ${paths}${found.length > 5 ? ', …' : ''}. Use a path or uuid.`);
    }
    return found[0];
  }
  if ('path' in ref) {
    let object: THREE.Object3D = scene;
    for (const part of ref.path.split('/').filter(p => p)) {
      const children = userChildren(object);
      const index = /^#(\d+)$/.exec(part);
      const matches = index ? [children[Number(index[1])]].filter(c => c) : children.filter(c => c.name === part);
      if (matches.length === 0) { throw new CommandError('not_found', `${objectPath(object) || 'The scene'} has no child ${part}.`); }
      if (matches.length > 1) { throw new CommandError('ambiguous', `${objectPath(object) || 'The scene'} has ${matches.length} children named ${part}; use #n.`); }
      object = matches[0];
    }
    if (object === scene) { throw new CommandError('bad_params', 'The path is empty.'); }
    return object;
  }
  throw new CommandError('bad_params', 'An object reference is { uuid }, { name } or { path }.');
}

/** Rounds away floating-point noise, so results read cleanly. */
const round = (n: number) => Math.round(n * 1e6) / 1e6;
export const vec = (v: THREE.Vector3 | THREE.Euler): Vec3 => [round(v.x), round(v.y), round(v.z)];

/** The world bounding box of an object with extent; none for lights, cameras and empty groups. */
function worldBox(object: THREE.Object3D): { min: Vec3; max: Vec3 } | undefined {
  if ((object as THREE.Light).isLight) { return undefined; }
  object.updateWorldMatrix(true, true);
  const box = new THREE.Box3().setFromObject(object, true);
  return box.isEmpty() ? undefined : { min: vec(box.min), max: vec(box.max) };
}

/** An object as the scene tree lists it, with `depth` levels of children. */
export function describe(object: THREE.Object3D, depth = 1): ObjectNode {
  const children = userChildren(object);
  const node: ObjectNode = {
    uuid: object.uuid,
    name: object.name,
    type: object.type,
    path: objectPath(object),
    visible: object.visible,
    childCount: children.length,
  };
  const box = worldBox(object);
  if (box) { node.box = box; }
  if (depth > 1 && children.length > 0) { node.children = children.map(child => describe(child, depth - 1)); }
  return node;
}

export function transformOf(object: THREE.Object3D): Transform {
  const degrees = new THREE.Vector3(object.rotation.x, object.rotation.y, object.rotation.z).multiplyScalar(THREE.MathUtils.RAD2DEG);
  return { position: vec(object.position), rotation: vec(degrees), scale: vec(object.scale) };
}

export function details(object: THREE.Object3D): ObjectDetails {
  const { children: _children, ...node } = describe(object, 1);
  const materials = new Set<string>();
  let vertices = 0;
  let triangles = 0;
  object.traverse(o => {
    if (isEditorHelper(o)) { return; }
    const mesh = o as THREE.Mesh;
    const geometry = mesh.geometry as THREE.BufferGeometry | undefined;
    const position = geometry?.attributes?.['position'];
    if (position) {
      vertices += position.count;
      if (mesh.isMesh) { triangles += Math.floor((geometry.index ? geometry.index.count : position.count) / 3); }
    }
    const material = (o as THREE.Mesh).material;
    for (const m of Array.isArray(material) ? material : material ? [material] : []) { materials.add(m.name || m.type); }
  });
  return {
    ...node,
    ...transformOf(object),
    parent: object.parent && object.parent.parent ? objectPath(object.parent) : undefined,
    materials: [...materials],
    vertices,
    triangles,
  };
}
