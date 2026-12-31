import { ANIMATION_CLIPS } from "../../lib/meshy/types";
import { createGalleryIO } from "../pregen/optimize";

const io = await createGalleryIO();
const rig = await io.read("spike-output/rig.glb");
const rigNodes = new Set(rig.getRoot().listNodes().map((n) => n.getName()));
console.log(`rig nodes: ${rigNodes.size}`);

const anims = (await io.read("spike-output/animate.glb")).getRoot().listAnimations();
let ok = anims.length === ANIMATION_CLIPS.length;
if (!ok) console.log(`EXPECTED ${ANIMATION_CLIPS.length} CLIPS, GOT ${anims.length}`);
for (const [i, anim] of anims.entries()) {
  const targets = new Set(anim.listChannels().map((c) => c.getTargetNode()?.getName() ?? "?"));
  const missing = [...targets].filter((t) => !rigNodes.has(t));
  if (missing.length > 0) ok = false;
  console.log(
    `${ANIMATION_CLIPS[i] ?? "(extra)"}: "${anim.getName()}" channels=${anim.listChannels().length} targets=${targets.size} missingInRig=${missing.length}${missing.length ? " -> " + missing.slice(0, 5).join(",") : ""}`,
  );
}
if (!ok) process.exit(1);
