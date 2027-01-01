import { createRoot } from "react-dom/client";
import { Canvas, useFrame } from "@react-three/fiber";
import * as THREE from "three";
import type { BuilderPart, BuilderSpec } from "@3dvibegame/scene-authority-ts";
import { AuthorityObject } from "../src/scene/AuthorityObject";
import { ReferenceWorld } from "../src/scene/ReferenceWorld";
import { DayNightCycle } from "../src/scene/sky/DayNightCycle";
import { defaultAvatarBuilderSpec } from "../src/scene/avatar/avatarSpec";
import { buildAvatarMesh } from "../src/scene/avatar/buildAvatarMesh";
import type { Vec3 } from "./contract";

// A 40-part house with small trim pieces that become hard to see at a distance.
function houseSpec(): BuilderSpec {
  const parts: BuilderPart[] = [];
  function box(material: string, dimensions: Vec3, local_position: Vec3) {
    parts.push({
      part_id: String(parts.length),
      primitive: "cube",
      material,
      dimensions,
      local_position,
      modifiers: [],
    });
  }
  box("#e7bd87", [5, 3, 4], [0, 1.5, 0]);
  box("#754527", [1, 2, 0.1], [0, 1, 2.05]);
  for (let i = 0; i < 6; i++) {
    box("#a14332", [5.6 - i * 0.9, 0.3, 4.5], [0, 3.15 + i * 0.3, 0]);
  }
  for (const x of [-1.6, 1.6]) {
    for (const side of [-1, 1]) {
      const z = side * 2.1;
      box("#82c3de", [1, 1, 0.1], [x, 1.6, side * 2.05]);
      for (const offset of [-0.5, 0, 0.5]) {
        box("#fff5d5", [1.1, 0.08, 0.08], [x, 1.6 + offset, z]);
        box("#fff5d5", [0.08, 1.1, 0.08], [x + offset, 1.6, z]);
      }
      box("#754527", [0.18, 3, 0.18], [Math.sign(x) * 2.48, 1.5, side * 2]);
    }
  }
  return {
    builder_version: "0.1",
    request_id: "room",
    intent_id: "house",
    operation: "create",
    object_category: "house",
    size_tier: "large",
    parts,
    instances: [{ instance_id: "0", anchor_mode: "absolute", offset: [0, 0, 0] }],
    placement: { mode: "absolute" },
    materials: [...new Set(parts.map((p) => p.material))],
    attachments: [],
    behaviors: [],
    diagnostics: [],
    complexity: { part_count: parts.length, instance_count: 1, behavior_count: 0 },
  };
}

const house = houseSpec();
const count = Number(new URLSearchParams(location.search).get("houses"));
const bodies = Array.from({ length: 20 }, (_, i) => {
  const body = buildAvatarMesh(defaultAvatarBuilderSpec(), { tintHue: i / 20 });
  body.position.set(i % 2 ? 0.7 : -0.7, 0, 3 - Math.floor(i / 2) * 1.6);
  return body;
});

let loaded = false;
THREE.DefaultLoadingManager.onLoad = () => {
  loaded = true;
};
THREE.DefaultLoadingManager.onError = (url) => {
  throw new Error(url);
};

const intervals: number[] = [];
let previous = 0;
let warmup = 15;
let mainCalls = 0;
let mainTriangles = 0;

function Measure() {
  useFrame(({ gl, scene, camera }) => {
    if (intervals.length === 60) return;
    camera.lookAt(0, 1.5, 0);
    const start = performance.now();
    // Three r180 resets its counters between the shadow and main passes.
    // Sample the fixed view once with that reset, then count both passes.
    gl.info.autoReset = warmup > 0;
    gl.info.reset();
    gl.render(scene, camera);
    if (!loaded) return;
    const { calls, triangles } = gl.info.render;
    if (warmup > 0) {
      warmup--;
      mainCalls = calls;
      mainTriangles = triangles;
      return;
    }
    if (previous) intervals.push(Number((start - previous).toFixed(3)));
    previous = start;
    if (intervals.length !== 60) return;
    const context = gl.getContext();
    const debug = context.getExtension("WEBGL_debug_renderer_info");
    const sorted = [...intervals].sort((a, b) => a - b);
    const percentile = (q: number) => sorted[Math.ceil(sorted.length * q) - 1];
    Object.assign(window, {
      result: {
        renderer: context.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? context.RENDERER),
        three: THREE.REVISION,
        houses: count,
        partsPerHouse: house.parts.length,
        avatars: bodies.length,
        mainCalls,
        shadowCalls: calls - mainCalls,
        mainTriangles,
        shadowTriangles: triangles - mainTriangles,
        p50Ms: percentile(0.5),
        p95Ms: percentile(0.95),
        fps: (1000 * intervals.length) / intervals.reduce((a, b) => a + b),
        intervals,
      },
    });
  }, 1);
  return null;
}

createRoot(document.body).render(
  <Canvas
    dpr={1}
    shadows={{ type: THREE.PCFSoftShadowMap }}
    camera={{ fov: 48, near: 0.1, far: 500, position: [0, 4.2, 9] }}
    gl={{ toneMapping: THREE.ACESFilmicToneMapping, outputColorSpace: THREE.SRGBColorSpace }}
  >
    <color attach="background" args={["#b8daf5"]} />
    <fog attach="fog" args={["#b8daf5", 60, 180]} />
    <DayNightCycle />
    <ReferenceWorld />
    {bodies.map((body) => (
      <primitive key={body.uuid} object={body} />
    ))}
    {Array.from({ length: count }, (_, i) => (
      <AuthorityObject
        key={i}
        selected={false}
        object={{
          object_id: String(i),
          world_id: "room",
          state: "public",
          version: 1,
          created_by: "bench",
          latest_editor: "bench",
          builder_spec: house,
          cooldown_remaining_seconds: 0,
          grace_remaining_seconds: 0,
          transform: {
            position: [((i % 10) - 4.5) * 8, 0, -4 - Math.floor(i / 10) * 8],
            rotation: [0, 0, 0],
            scale: [1, 1, 1],
          },
        }}
      />
    ))}
    <Measure />
  </Canvas>,
);
