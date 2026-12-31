/**
 * Curated gallery prompts. What they bake in:
 *
 * - Bipeds, standing upright, hands empty: a held prop fuses to the hand and
 *   the auto-rigger bends it with the arm.
 * - No capes, skirts, or cloaks. Loose geometry gets skinned to the legs and
 *   stretches when the character runs.
 * - No arm pose. The mesh stage asks for a t-pose, and "arms at sides" in the
 *   prompt argues with it.
 * - Density comes from the mesh stage's `target_polycount`, never the prompt.
 *
 * The gallery cards show these and the manifest records them, so changing one
 * means regenerating that character.
 */

export interface GalleryPrompt {
  /** URL-safe id; doubles as the directory name under public/gallery/. */
  slug: string;
  prompt: string;
}

export const GALLERY_PROMPTS: readonly GalleryPrompt[] = [
  {
    slug: "knight",
    prompt:
      "knight in fitted full plate armor and a closed helmet, empty hands, standing upright, facing forward",
  },
  {
    slug: "robot-butler",
    prompt:
      "brass steampunk robot butler with articulated arms, empty hands, standing upright, facing forward",
  },
  {
    slug: "goblin-scout",
    prompt:
      "forest goblin scout in fitted leather armor and trousers, empty hands, standing upright, facing forward",
  },
  {
    slug: "astronaut",
    prompt:
      "astronaut explorer in an orange spacesuit with backpack, empty hands, standing upright, facing forward",
  },
  {
    slug: "shield-maiden",
    prompt:
      "viking shield-maiden in chainmail shirt and trousers, empty hands, standing upright, facing forward",
  },
  {
    slug: "street-samurai",
    prompt:
      "cyberpunk street samurai in a fitted neon jacket and cargo pants, empty hands, standing upright, facing forward",
  },
  {
    slug: "clockwork-puppet",
    prompt:
      "wooden clockwork puppet adventurer with jointed limbs, empty hands, standing upright, facing forward",
  },
  {
    slug: "desert-ranger",
    prompt:
      "desert ranger in a fitted tunic and trousers with goggles, empty hands, standing upright, facing forward",
  },
];

/**
 * Characters finish in whatever order Meshy gets to them, but the first entry is
 * who a cold visitor meets. Entries this list doesn't know go last.
 */
export function inPromptOrder<T extends { slug: string }>(entries: readonly T[]): T[] {
  const rank = (entry: T): number => {
    const index = GALLERY_PROMPTS.findIndex((prompt) => prompt.slug === entry.slug);
    return index === -1 ? GALLERY_PROMPTS.length : index;
  };
  return [...entries].sort((a, b) => rank(a) - rank(b));
}
