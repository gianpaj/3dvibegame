import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
  compileVoxelBuilderSpec,
  parseVoxelBuilderSpec,
  type AuthorityObject,
} from "@3dvibegame/scene-authority-ts";
import pine from "../../fixtures/pine-tree.voxel-builder.json";
import { buildAvatarMesh } from "../../scene/avatar/buildAvatarMesh";
import { createAuthorityObject } from "./createAuthorityObject";

function tree(): AuthorityObject {
  const spec = parseVoxelBuilderSpec(pine);
  spec.materials[0].color_hint = "#ea724b";
  spec.materials[1].color_hint = "yellow";
  return {
    object_id: "tree",
    world_id: "room",
    version: 1,
    state: "public",
    created_by: "player",
    latest_editor: "player",
    cooldown_remaining_seconds: 0,
    grace_remaining_seconds: 0,
    builder_spec: compileVoxelBuilderSpec(spec),
    transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
  };
}

function render(object: AuthorityObject, batchParts?: boolean, selected = false) {
  return createAuthorityObject({ object, batchParts, selected, resolveAnchor: () => null });
}

function meshes(group: THREE.Object3D) {
  const result: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] = [];
  group.traverse((child) => {
    if (child instanceof THREE.Mesh) result.push(child);
  });
  return result;
}

describe("object mesh batching", () => {
  it("combines columns and blobs with their compiled color hints and shadow flags", () => {
    const object = tree();
    const parts = meshes(render(object, false).group);
    const merged = meshes(render(object).group);
    expect(merged).toHaveLength(1);
    const [mesh] = merged;
    expect(mesh.castShadow && mesh.receiveShadow).toBe(true);
    expect(mesh.material.vertexColors).toBe(true);
    expect(mesh.material.color.getHex()).toBe(0xffffff);
    const colors = mesh.geometry.getAttribute("color");
    const startOfCanopy = parts[0].geometry.getAttribute("position").count;
    expect(new THREE.Color().fromBufferAttribute(colors, 0).getHexString()).toBe("ea724b");
    expect(new THREE.Color().fromBufferAttribute(colors, startOfCanopy).getHexString()).toBe(
      "eecc22",
    );
    expect(mesh.geometry.index?.count).toBe(
      parts[0].geometry.index!.count + parts[1].geometry.getAttribute("position").count,
    );
  });

  it("keeps transforms, picking, collision bounds and selection rings across instances", () => {
    const object = tree();
    const { instances, parts } = object.builder_spec;
    instances.push({ ...instances[0], instance_id: "other", offset: [12, 0, 0] });
    parts[1].local_position = [2, 3, 2];
    parts[1].local_rotation = [0.2, 0, 0.3];
    parts[1].local_scale = [1, 2, 0.5];
    object.transform = { position: [2, 1, 3], rotation: [0, Math.PI / 4, 0], scale: [2, 1, 2] };
    const original = render(object, false);
    const batched = render(object);
    expect(meshes(batched.group)).toHaveLength(2);
    expect(batched.bounds).toEqual(new THREE.Box3().setFromObject(original.group));
    expect(batched.focusPoint).toEqual(original.focusPoint);
    batched.group.updateMatrixWorld();
    for (const mesh of meshes(original.group)) {
      const center = mesh.getWorldPosition(new THREE.Vector3());
      const ray = new THREE.Raycaster(
        center.add(new THREE.Vector3(0, 0, 5)),
        new THREE.Vector3(0, 0, -1),
      );
      const [hit] = ray.intersectObject(batched.group);
      expect(hit.distance).toBeCloseTo(ray.intersectObject(original.group)[0].distance);
      expect(hit.object.parent?.parent?.userData.objectId).toBe("tree");
    }
    const selected = render(object, true, true);
    expect(meshes(selected.group).at(-1)?.geometry).toBeInstanceOf(THREE.TorusGeometry);
    expect(selected.bounds).toEqual(
      new THREE.Box3().setFromObject(render(object, false, true).group),
    );
  });

  it("rebuilds the edited object without changing its previous copy", () => {
    const object = tree();
    const original = render(object);
    object.transform.position[0] += 5;
    object.builder_spec.parts[0].material = "blue";
    object.state = "edit_locked";
    object.version++;
    const edited = render(object);
    expect(edited.focusPoint.x).toBeCloseTo(original.focusPoint.x + 5);
    expect(meshes(edited.group)[1].geometry).toBeInstanceOf(THREE.TorusGeometry);
    const trunkColor = (group: THREE.Group) =>
      new THREE.Color()
        .fromBufferAttribute(meshes(group)[0].geometry.getAttribute("color"), 0)
        .getHexString();
    expect(trunkColor(edited.group)).toBe("2255cc");
    expect(trunkColor(original.group)).toBe("ea724b");
  });

  it("keeps glass and distinct emissive colors separate from ordinary parts", () => {
    const object = tree();
    const parts = object.builder_spec.parts;
    parts.push({ ...parts[0], material: "glass_block" });
    parts.push(
      { ...parts[0], modifiers: ["soft_glow"] },
      { ...parts[1], modifiers: ["soft_glow"] },
    );
    const materials = meshes(render(object).group).map((mesh) => mesh.material);
    expect(materials).toHaveLength(4);
    expect(materials.some((material) => material.roughness === 0.2)).toBe(true);
    expect(new Set(materials.map((material) => material.emissive.getHex())).size).toBe(3);
  });

  it("retains individually sortable archive parts and tintable avatar materials", () => {
    const object = tree();
    object.state = "archived";
    const archived = meshes(render(object).group.children[0]);
    expect(archived).toHaveLength(2);
    expect(archived.every((mesh) => mesh.material.transparent)).toBe(true);
    const avatar = meshes(buildAvatarMesh(object.builder_spec, { tintHue: 0.35 }));
    expect(avatar).toHaveLength(2);
    for (const mesh of avatar) {
      expect(mesh.material.color.getHSL({ h: 0, s: 0, l: 0 }).h).toBeCloseTo(0.35);
    }
  });
});
