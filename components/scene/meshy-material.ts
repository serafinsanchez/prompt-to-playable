import * as THREE from "three";

/**
 * Meshy rig GLBs arrive dressed for a web viewer, which fights a lit game
 * scene. What was found, and what is done about it:
 *
 * 1. `emissiveTexture` is the basecolor at `emissiveFactor [1,1,1]`: the
 *    character glows its own paint so viewers never show black. On our
 *    stage that adds up to pure white. Switched off.
 * 2. `KHR_materials_specular` ships `specularColorFactor [2,2,2]`, doubling
 *    every highlight. Reset to neutral.
 * 3. A rig without a metallic-roughness map (every API v1 one, or a v2
 *    texture made without PBR) falls back to the glTF defaults: metalness 1, roughness 1. Metalness 1 helps,
 *    since metal takes no diffuse and a near-white basecolor stops
 *    saturating. Roughness 1 turns reflections into clay, so it is clamped
 *    to where the environment light (StageEnvironment) reads as metal.
 *
 * The pipeline's own characters, gallery included, do carry the map, which says per pixel what is metal and
 * what is cloth. Its factors are multipliers on that map, so 3 is skipped and
 * only the glow and the highlight boost go. Its paint is also the metal's true
 * color rather than near-white, so it needs a brighter room: see
 * `lightMappedMetals`.
 */

/**
 * Roughness clamp for materials that came without a metallic-roughness map.
 * Kept toward matte: the stage's hot key/rim lights are tuned for dark baked
 * textures, and glossier metal speculars them into white clipping.
 */
export const MESHY_ROUGHNESS_MIN = 0.55;
export const MESHY_ROUGHNESS_MAX = 0.8;

/**
 * Environment strength for materials with a real metallic-roughness map. The
 * scene's own level is held down for unmapped, near-white metal; at that
 * level honest steel renders black, because metal shows only what it reflects.
 */
export const MAPPED_ENVIRONMENT_INTENSITY = 1;

function standardMaterials(root: THREE.Object3D): Set<THREE.MeshStandardMaterial> {
  const found = new Set<THREE.MeshStandardMaterial>();
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if (material instanceof THREE.MeshStandardMaterial) found.add(material);
    }
  });
  return found;
}

/**
 * Give mapped materials the stage's environment at their own strength. three
 * ignores `envMapIntensity` unless the material holds the map itself. Returns
 * the undo: the scene owns the texture and will dispose of it.
 */
export function lightMappedMetals(
  root: THREE.Object3D,
  environment: THREE.Texture | null,
): () => void {
  const mapped = [...standardMaterials(root)].filter((material) => material.metalnessMap);
  for (const material of mapped) {
    material.envMap = environment;
    material.envMapIntensity = MAPPED_ENVIRONMENT_INTENSITY;
    material.needsUpdate = true;
  }
  return () => {
    for (const material of mapped) {
      material.envMap = null;
      material.needsUpdate = true;
    }
  };
}

/** Normalize every standard material under `root`; returns how many were touched. */
export function normalizeMeshyMaterials(root: THREE.Object3D): number {
  const seen = standardMaterials(root);

  for (const material of seen) {
    material.emissiveIntensity = 0;
    // A surviving MR map is authoritative — factors are its multipliers, leave them.
    if (!material.metalnessMap && !material.roughnessMap) {
      material.roughness = THREE.MathUtils.clamp(
        material.roughness,
        MESHY_ROUGHNESS_MIN,
        MESHY_ROUGHNESS_MAX,
      );
    }
    if (material instanceof THREE.MeshPhysicalMaterial) {
      // Undo the exported specularColorFactor [2,2,2] viewer boost.
      material.specularColor.setScalar(1);
      material.specularIntensity = Math.min(material.specularIntensity, 1);
    }
    material.needsUpdate = true;
  }

  return seen.size;
}
