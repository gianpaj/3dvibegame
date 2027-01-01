import type { AuthorityObject, BuilderPart } from "@3dvibegame/scene-authority-ts";
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

interface AuthorityObjectConfig {
  object: AuthorityObject;
  selected?: boolean;
  batchParts?: boolean;
  resolveAnchor(referenceId?: string | null): THREE.Vector3 | null;
}

export function createAuthorityObject({
  object,
  selected = false,
  batchParts = true,
  resolveAnchor,
}: AuthorityObjectConfig) {
  const group = new THREE.Group();
  group.name = object.object_id;
  group.userData.objectId = object.object_id;
  const focusAccumulator = new THREE.Vector3();
  const bounds = new THREE.Box3();

  object.builder_spec.instances.forEach((instance) => {
    const instanceGroup = new THREE.Group();
    instanceGroup.position.copy(
      resolveInstancePosition({
        object,
        instance,
        resolveAnchor,
      }),
    );
    instanceGroup.rotation.set(...object.transform.rotation);
    instanceGroup.scale.set(...object.transform.scale);

    const meshes = object.builder_spec.parts.map((part, partIndex) => {
      const partMesh = createPartMesh(part, partIndex, object.state);
      partMesh.position.copy(resolvePartPosition(object.builder_spec.parts, part, partIndex));
      if (part.local_rotation) {
        partMesh.rotation.set(...part.local_rotation);
      }
      if (part.local_scale) {
        partMesh.scale.set(...part.local_scale);
      }
      instanceGroup.add(partMesh);
      return partMesh;
    });

    // Rotating a single enclosing box can inflate collision bounds across gaps.
    bounds.expandByObject(instanceGroup);
    if (batchParts) batchOpaqueParts(instanceGroup, meshes);

    group.add(instanceGroup);
    focusAccumulator.add(instanceGroup.position);
  });
  const focusPoint =
    !bounds.isEmpty()
      ? bounds.getCenter(new THREE.Vector3()).setY(
          THREE.MathUtils.lerp(bounds.min.y, bounds.max.y, 0.58),
        )
      : object.builder_spec.instances.length > 0
        ? focusAccumulator.multiplyScalar(1 / object.builder_spec.instances.length)
        : new THREE.Vector3();
  const ringMetrics = measureRingMetrics(bounds);

  let ring;
  if (selected && object.state === "public") {
    ring = createSelectionRing(ringMetrics.radius);
  } else if (object.state === "grace" || object.state === "edit_locked") {
    ring = createStateRing(object.state, ringMetrics.radius);
  } else if (object.state === "archived") {
    ring = createArchiveRing(ringMetrics.radius);
  }

  if (ring) {
    ring.position.set(focusPoint.x, ringMetrics.y, focusPoint.z);
    group.add(ring);
    bounds.expandByObject(ring);
  }

  return { group, focusPoint, bounds };
}

function batchOpaqueParts(
  group: THREE.Group,
  meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[],
) {
  if (meshes.length < 2) return;
  const batches = new Map<string, typeof meshes>();
  for (const mesh of meshes) {
    const { roughness, metalness, emissive, emissiveIntensity } = mesh.material;
    // Transparent parts need individual depth sorting, mirrored parts their own winding.
    if (mesh.material.transparent || mesh.matrix.determinant() <= 0) continue;
    const key = [roughness, metalness, ...emissive.toArray(), emissiveIntensity].join(",");
    const batch = batches.get(key);
    if (batch) batch.push(mesh);
    else batches.set(key, [mesh]);
  }

  for (const batch of batches.values()) {
    if (batch.length < 2) continue;
    const geometries = batch.map(({ geometry, matrix, material }) => {
      geometry.applyMatrix4(matrix);
      const count = geometry.getAttribute("position").count;
      // Blobs are unindexed, while boxes and columns already have indices.
      if (!geometry.index) geometry.setIndex(Array.from({ length: count }, (_, i) => i));
      const colors = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
      const { r, g, b } = material.color;
      for (let i = 0; i < count; i++) colors.setXYZ(i, r, g, b);
      geometry.setAttribute("color", colors);
      return geometry;
    });
    const geometry = mergeGeometries(geometries);
    if (!geometry) throw new Error("Incompatible object part geometries");
    const material = batch[0].material;
    material.color.set(0xffffff);
    material.vertexColors = true;
    const merged = new THREE.Mesh(geometry, material);
    merged.castShadow = true;
    merged.receiveShadow = true;
    group.remove(...batch);
    group.add(merged);
  }
}

function resolveInstancePosition({
  object,
  instance,
  resolveAnchor,
}: {
  object: AuthorityObject;
  instance: AuthorityObject["builder_spec"]["instances"][number];
  resolveAnchor(referenceId?: string | null): THREE.Vector3 | null;
}) {
  const placement = object.builder_spec.placement;
  const reference =
    resolveAnchor(instance.reference_object ?? placement.reference_object) ??
    new THREE.Vector3();

  return reference
    .clone()
    .add(new THREE.Vector3(...instance.offset))
    .add(new THREE.Vector3(...object.transform.position));
}

function resolvePartPosition(
  parts: BuilderPart[],
  part: BuilderPart,
  partIndex: number,
) {
  if (part.local_position) {
    return new THREE.Vector3(...part.local_position);
  }

  const yBase = part.dimensions[1] / 2;

  if (part.part_id === "canopy") {
    const trunk = parts.find((candidate) => candidate.part_id === "main");
    return new THREE.Vector3(0, (trunk?.dimensions[1] ?? 0) + yBase * 0.8, 0);
  }

  return new THREE.Vector3(0, yBase + partIndex * 0.02, 0);
}

function createPartMesh(
  part: BuilderPart,
  partIndex: number,
  state: AuthorityObject["state"],
) {
  const geometry = createGeometry(part);
  const material = createMaterial(part.material, part.modifiers, state);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.partIndex = partIndex;
  return mesh;
}

function createGeometry(part: BuilderPart) {
  const [width, height, depth] = part.dimensions;

  switch (part.primitive) {
    case "column":
      return new THREE.CylinderGeometry(width * 0.45, depth * 0.5, height, 18);
    case "blob":
      return new THREE.DodecahedronGeometry(Math.max(width, height, depth) * 0.48, 0);
    default:
      return new THREE.BoxGeometry(width, height, depth);
  }
}

function createMaterial(
  name: string,
  modifiers: string[],
  state: AuthorityObject["state"],
) {
  const color = resolveMaterialColor(name);
  const glowing = modifiers.includes("soft_glow") || name === "neon";
  const archiveColor = new THREE.Color(color).lerp(new THREE.Color("#d7dfdb"), 0.56);

  return new THREE.MeshStandardMaterial({
    color: state === "archived" ? archiveColor : color,
    roughness: state === "archived" ? 0.92 : name === "glass_block" ? 0.2 : 0.84,
    metalness: state === "archived" ? 0.01 : glowing ? 0.08 : 0.03,
    emissive:
      state === "archived"
        ? new THREE.Color("#9fb4ad").multiplyScalar(0.18)
        : glowing
          ? new THREE.Color(color).multiplyScalar(0.35)
          : new THREE.Color("#000000"),
    emissiveIntensity: state === "archived" ? 0.2 : glowing ? 0.5 : 0,
    transparent: state === "archived",
    opacity: state === "archived" ? 0.62 : 1,
  });
}

function createStateRing(state: AuthorityObject["state"], radius: number) {
  const color = state === "grace" ? "#ffd36a" : "#ff945f";
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(radius, Math.max(radius * 0.035, 0.045), 12, 48),
    new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.18,
      roughness: 0.55,
      metalness: 0.08,
    }),
  );
  ring.rotation.x = Math.PI / 2;
  return ring;
}

function createSelectionRing(radius: number) {
  const color = "#a9f0ff";
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(radius, Math.max(radius * 0.02, 0.03), 10, 48),
    new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.1,
      transparent: true,
      opacity: 0.9,
      roughness: 0.65,
      metalness: 0.02,
    }),
  );
  ring.rotation.x = Math.PI / 2;
  return ring;
}

function createArchiveRing(radius: number) {
  const color = "#d7dfdb";
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(radius, Math.max(radius * 0.026, 0.035), 10, 64),
    new THREE.MeshStandardMaterial({
      color,
      emissive: "#7f9690",
      emissiveIntensity: 0.12,
      transparent: true,
      opacity: 0.72,
      roughness: 0.9,
      metalness: 0.01,
    }),
  );
  ring.rotation.x = Math.PI / 2;
  return ring;
}

function measureRingMetrics(bounds: THREE.Box3) {
  if (bounds.isEmpty()) {
    return {
      radius: 1.8,
      y: 0.04,
    };
  }

  const size = bounds.getSize(new THREE.Vector3());
  const footprint = Math.max(size.x, size.z);

  return {
    radius: Math.max(footprint * 0.55, 0.9),
    y: bounds.min.y + 0.04,
  };
}

function resolveMaterialColor(name: string) {
  // Hex passthrough — color_hint may be a raw hex string.
  if (/^#[0-9a-f]{3,8}$/i.test(name)) return name;

  switch (name) {
    // Named materials
    case "wood":       return "#8f6745";
    case "moss_stone": return "#6d8860";
    case "neon":       return "#4de8c3";
    case "glass_block":return "#d3f5ff";
    case "jelly":      return "#ff7cb1";
    case "cloud":      return "#f4f7ff";
    case "lava_light": return "#ff9a3d";
    case "void":       return "#40355e";
    // Color names (used directly as material_id, or resolved from color_hint)
    case "red":    return "#c63a36";
    case "blue":   return "#2255cc";
    case "green":  return "#22aa44";
    case "dark_green": return "#2f6f3e";
    case "dark green": return "#2f6f3e";
    case "forest_green": return "#1f7a3a";
    case "forest green": return "#1f7a3a";
    case "yellow": return "#eecc22";
    case "black":  return "#222222";
    case "white":  return "#eeeeee";
    case "purple": return "#882299";
    case "orange": return "#dd7722";
    case "pink":   return "#ee6699";
    case "brown":  return "#885533";
    case "cyan":   return "#22aacc";
    case "gray":
    case "grey":   return "#888888";
    default:       return "#7aaec2";
  }
}
