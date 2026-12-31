/**
 * Meshy rig GLBs are dressed for a web viewer: they glow their own basecolor
 * and double their highlights, which blows out under stage lights. The
 * gallery's v1 rigs also lack a metallic-roughness map, leaving glTF defaults
 * (metalness 1, roughness 1). normalizeMeshyMaterials() undoes all of it at
 * load, and defers to the map on a rig that has one.
 */

import { describe, expect, it } from "vitest";
import * as THREE from "three";

import {
  lightMappedMetals,
  MAPPED_ENVIRONMENT_INTENSITY,
  MESHY_ROUGHNESS_MAX,
  MESHY_ROUGHNESS_MIN,
  normalizeMeshyMaterials,
} from "../../components/scene/meshy-material";

/** A mesh shaped like Meshy rig output: emissive self-glow, no MR map. */
function meshyLikeMesh(): THREE.Mesh {
  const texture = new THREE.Texture();
  const material = new THREE.MeshStandardMaterial({
    map: texture,
    emissive: new THREE.Color(1, 1, 1),
    emissiveMap: texture,
    emissiveIntensity: 1,
    metalness: 1,
    roughness: 1,
  });
  return new THREE.Mesh(new THREE.BufferGeometry(), material);
}

describe("normalizeMeshyMaterials", () => {
  it("kills the emissive self-glow and clamps the unmapped roughness, keeping metalness", () => {
    const root = new THREE.Group();
    const mesh = meshyLikeMesh();
    root.add(mesh);

    const touched = normalizeMeshyMaterials(root);

    const material = mesh.material as THREE.MeshStandardMaterial;
    expect(touched).toBe(1);
    expect(material.emissiveIntensity).toBe(0);
    // Metal 1 is what stops the white diffuse blowout — it must survive.
    expect(material.metalness).toBe(1);
    expect(material.roughness).toBeGreaterThanOrEqual(MESHY_ROUGHNESS_MIN);
    expect(material.roughness).toBeLessThanOrEqual(MESHY_ROUGHNESS_MAX);
  });

  it("resets the exported specularColorFactor [2,2,2] boost on physical materials", () => {
    const root = new THREE.Group();
    const material = new THREE.MeshPhysicalMaterial({ emissiveIntensity: 1 });
    material.specularColor.setScalar(2);
    material.specularIntensity = 1;
    root.add(new THREE.Mesh(new THREE.BufferGeometry(), material));

    normalizeMeshyMaterials(root);

    expect(material.specularColor.r).toBe(1);
    expect(material.specularIntensity).toBeLessThanOrEqual(1);
  });

  it("leaves a material with a real metallic-roughness map alone (only the glow goes)", () => {
    const root = new THREE.Group();
    const mesh = meshyLikeMesh();
    const material = mesh.material as THREE.MeshStandardMaterial;
    material.metalnessMap = new THREE.Texture();
    material.roughnessMap = material.metalnessMap;
    root.add(mesh);

    normalizeMeshyMaterials(root);

    // A surviving MR map is authoritative — factors must stay at 1 so the
    // map's values pass through unscaled.
    expect(material.emissiveIntensity).toBe(0);
    expect(material.metalness).toBe(1);
    expect(material.roughness).toBe(1);
  });

  it("is idempotent and handles material arrays and non-standard materials", () => {
    const root = new THREE.Group();
    const mesh = meshyLikeMesh();
    const second = new THREE.Mesh(
      new THREE.BufferGeometry(),
      [new THREE.MeshBasicMaterial(), (meshyLikeMesh().material as THREE.MeshStandardMaterial)],
    );
    root.add(mesh, second);

    const first = normalizeMeshyMaterials(root);
    const again = normalizeMeshyMaterials(root);

    expect(first).toBe(2); // basic material skipped, standard ones touched
    expect(again).toBe(2); // second pass finds the same materials, changes nothing
    expect((mesh.material as THREE.MeshStandardMaterial).emissiveIntensity).toBe(0);
  });
});

describe("lightMappedMetals", () => {
  it("lights only materials with a real metal map, and lets go of the shared texture", () => {
    const root = new THREE.Group();
    const [mapped, unmapped] = [meshyLikeMesh(), meshyLikeMesh()];
    const steel = mapped.material as THREE.MeshStandardMaterial;
    steel.metalnessMap = new THREE.Texture();
    root.add(mapped, unmapped);
    const environment = new THREE.Texture();

    const undo = lightMappedMetals(root, environment);
    expect(steel.envMap).toBe(environment);
    expect(steel.envMapIntensity).toBe(MAPPED_ENVIRONMENT_INTENSITY);
    // The gallery's v1 rigs keep the scene's own, dimmer level.
    expect((unmapped.material as THREE.MeshStandardMaterial).envMap).toBeNull();

    undo();
    expect(steel.envMap).toBeNull();
  });
});
