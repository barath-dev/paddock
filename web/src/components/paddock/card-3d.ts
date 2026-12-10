import {
  AmbientLight,
  CanvasTexture,
  Color,
  DirectionalLight,
  ExtrudeGeometry,
  Group,
  LinearFilter,
  LinearMipmapLinearFilter,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NoToneMapping,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  ShadowMaterial,
  Shape,
  ShapeGeometry,
  SRGBColorSpace,
  Vector2,
  VSMShadowMap,
  WebGLRenderer,
  type BufferGeometry,
  type Material,
  type Texture,
} from "three";
import { faceCanvas, linkHeading, mark, SIZES, storyHeading, type CardData, type Layout, type Picture } from "./share-card";

/**
 * Your leaderboard card as a physical card in 3D: thick, with rounded corners and soft edges,
 * turned a little in perspective, with a clearcoat that catches the light, standing in front of
 * a plain light grey backdrop that takes its shadow. The share dialog's preview is this scene,
 * turning toward the pointer; Save, Copy and Share render it again at the resting angle, square
 * or story. three.js comes in only with the dialog (it imports this file on demand).
 */

const BACKDROP = "#ececef";
// The card in the scene's units: 5 by 7, like a trading card.
const CW = 5;
const CH = 7;
const DEPTH = 0.1;
const RADIUS = 0.42;
const BEVEL = 0.035;
const deg = MathUtils.degToRad;
/** Where it rests, and where exports show it: almost straight on, turned a touch left and tipped
 * back, so it reads easily at phone size and the edge and shadow still show. */
export type Angle = { x: number; y: number; z: number };
const REST_DEGREES: Angle = { x: 4, y: -6, z: 1 };
/** How far it turns toward the pointer. */
const REACH = deg(14);
/** The camera's distance and height for each picture size; `at`, where across the picture the
 * card sits, when not in the middle (the link preview keeps the left for its heading). */
const FRAMING: Record<Picture, { distance: number; lift: number; at?: number }> = {
  square: { distance: 18, lift: 0 },
  story: { distance: 21.4, lift: 1.05 },
  link: { distance: 18, lift: 0, at: 0.74 },
};

function rounded(w: number, h: number, r: number) {
  const s = new Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x + w, y + h - r);
  s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
  s.lineTo(x + r, y + h);
  s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(x, y + r);
  s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
  return s;
}

/** A flat rounded face whose texture fills it edge to edge. */
function faceGeometry() {
  const geometry = new ShapeGeometry(rounded(CW, CH, RADIUS), 24);
  const pos = geometry.attributes.position;
  const uv = geometry.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) + CW / 2) / CW, (pos.getY(i) + CH / 2) / CH);
  uv.needsUpdate = true;
  return geometry;
}

function texture(canvas: HTMLCanvasElement): Texture {
  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace;
  // Raised to the GPU's best once there's a renderer to ask (sharp text at an angle).
  t.anisotropy = 8;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  return t;
}

/** The back: white, with the mark in the middle. */
function backCanvas() {
  const c = document.createElement("canvas");
  c.width = 500;
  c.height = 700;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, c.width, c.height);
  mark(ctx, 190, 290, 120);
  return c;
}

/** A soft dark pool behind the card: the light it blocks from the room, not only the key light. */
function pool() {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  g.addColorStop(0, "rgba(15, 23, 42, 0.5)");
  g.addColorStop(0.55, "rgba(15, 23, 42, 0.18)");
  g.addColorStop(1, "rgba(15, 23, 42, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  return c;
}

export type CardScene = {
  /** Where the pointer is over the preview, -1..1 each way, or null to go back to rest. */
  point(x: number | null, y: number | null): void;
  /** The preview's size and the picture it frames. */
  resize(width: number, height: number, layout: Layout): void;
  /** The picture to share, at the resting angle. */
  /** The card at rest as a picture: PNG, or JPEG (smaller, for link previews) with `quality`. */
  exportPicture(layout: Picture, type?: "image/png" | "image/jpeg", quality?: number): Promise<Blob>;
  dispose(): void;
};

export async function createCardScene(canvas: HTMLCanvasElement, card: CardData, still: boolean, restDegrees: Angle = REST_DEGREES): Promise<CardScene> {
  const REST = { x: deg(restDegrees.x), y: deg(restDegrees.y), z: deg(restDegrees.z) };
  const face = texture(await faceCanvas(card));
  const back = texture(backCanvas());
  const shade = texture(pool());
  const geometries: BufferGeometry[] = [];
  const materials: Material[] = [];
  const keep = <T extends BufferGeometry | Material>(x: T) => {
    if ("isMaterial" in x) materials.push(x as Material);
    else geometries.push(x as BufferGeometry);
    return x;
  };

  const scene = new Scene();
  scene.background = new Color(BACKDROP);

  // The card: an extruded rounded body with softened edges, the face on the front, the mark behind.
  const body = keep(
    new ExtrudeGeometry(rounded(CW, CH, RADIUS), { depth: DEPTH, bevelEnabled: true, bevelThickness: BEVEL, bevelSize: BEVEL, bevelSegments: 5, curveSegments: 28 }),
  );
  body.translate(0, 0, -DEPTH / 2);
  const front = DEPTH / 2 + BEVEL + 0.003;
  const cardGroup = new Group();
  const bodyMesh = new Mesh(body, keep(new MeshStandardMaterial({ color: "#f3f3f5", roughness: 0.55 })));
  // The face lights itself a little from its own picture, so its white stays white and its colours
  // true; the lights then shade it and the clearcoat catches them.
  const faceMesh = new Mesh(
    keep(faceGeometry()),
    keep(new MeshPhysicalMaterial({ map: face, emissive: 0xffffff, emissiveMap: face, emissiveIntensity: 0.42, roughness: 0.48, clearcoat: 0.8, clearcoatRoughness: 0.18 })),
  );
  faceMesh.position.z = front;
  const backMesh = new Mesh(keep(faceGeometry()), keep(new MeshStandardMaterial({ map: back, roughness: 0.6 })));
  backMesh.rotation.y = Math.PI;
  backMesh.position.z = -front;
  for (const m of [bodyMesh, faceMesh, backMesh]) m.castShadow = true;
  cardGroup.add(bodyMesh, faceMesh, backMesh);
  scene.add(cardGroup);

  // The backdrop behind it takes the shadow; a soft pool under that grounds it.
  const wall = new Mesh(keep(new PlaneGeometry(90, 90)), keep(new ShadowMaterial({ opacity: 0.2 })));
  wall.position.z = -1.9;
  wall.receiveShadow = true;
  scene.add(wall);
  const poolMesh = new Mesh(keep(new PlaneGeometry(CW * 1.75, CH * 1.45)), keep(new MeshBasicMaterial({ map: shade, transparent: true, depthWrite: false, opacity: 0.5 })));
  poolMesh.position.set(0.55, -0.7, -1.88);
  scene.add(poolMesh);

  // Light: a key from the upper left that casts the soft shadow, a little fill from the right.
  scene.add(new AmbientLight(0xffffff, 0.8));
  const key = new DirectionalLight(0xffffff, 1.05);
  key.position.set(-6, 9, 14);
  key.castShadow = true;
  // A coarse map, blurred wide: a soft shadow, as from a large window rather than a bulb.
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -9, right: 9, top: 11, bottom: -11, near: 1, far: 50 });
  key.shadow.radius = 34;
  key.shadow.blurSamples = 32;
  key.shadow.bias = -0.0004;
  scene.add(key);
  const fill = new DirectionalLight(0xffffff, 0.28);
  fill.position.set(8, -3, 8);
  scene.add(fill);

  const camera = new PerspectiveCamera(28, 1, 0.1, 100);
  const frame = (layout: Picture, aspect: number) => {
    const f = FRAMING[layout];
    camera.position.set(0, f.lift, f.distance);
    camera.lookAt(0, f.lift, 0);
    if (f.at) {
      // The picture is the left part of a wider one with the card in its middle: the card moves
      // over without the camera turning, so it looks just as it does centred.
      const wide = 2 * f.at;
      camera.aspect = aspect * wide;
      camera.setViewOffset(aspect * wide, 1, 0, 0, aspect, 1);
    } else {
      camera.aspect = aspect;
      camera.clearViewOffset();
    }
    camera.updateProjectionMatrix();
  };

  const makeRenderer = (target?: HTMLCanvasElement, antialias = true) => {
    const r = new WebGLRenderer({ canvas: target, antialias, preserveDrawingBuffer: true });
    r.outputColorSpace = SRGBColorSpace;
    r.toneMapping = NoToneMapping;
    r.shadowMap.enabled = true;
    r.shadowMap.type = VSMShadowMap;
    return r;
  };
  const renderer = makeRenderer(canvas);
  const sharpest = renderer.capabilities.getMaxAnisotropy();
  for (const t of [face, back]) t.anisotropy = sharpest;

  // Turning: ease toward where the pointer is, and back to rest without it.
  const now = { x: 0, y: 0 };
  const goal = { x: 0, y: 0 };
  let frameId = 0;
  const pose = (x: number, y: number) => cardGroup.rotation.set(REST.x - y * REACH, REST.y + x * REACH, REST.z);
  const draw = () => {
    pose(now.x, now.y);
    renderer.render(scene, camera);
  };
  const step = () => {
    now.x += (goal.x - now.x) * 0.14;
    now.y += (goal.y - now.y) * 0.14;
    // Close enough: land exactly, so at rest it's the same picture as the one you share.
    const settled = Math.abs(goal.x - now.x) + Math.abs(goal.y - now.y) < 0.0015;
    if (settled) Object.assign(now, goal);
    draw();
    frameId = settled ? 0 : requestAnimationFrame(step);
  };
  let layoutNow: Layout = "square";

  return {
    point(x, y) {
      if (still) return;
      goal.x = x ?? 0;
      goal.y = y ?? 0;
      if (!frameId) frameId = requestAnimationFrame(step);
    },
    resize(width, height, layout) {
      layoutNow = layout;
      // Drawn finer than the screen and shrunk by the browser, so the small text stays crisp.
      renderer.setPixelRatio(Math.min(3, (window.devicePixelRatio || 1) * 1.5));
      renderer.setSize(width, height, false);
      frame(layout, width / height);
      draw();
    },
    async exportPicture(layout, type = "image/png", quality) {
      const { w, h } = SIZES[layout];
      // Rendered at twice the size and shrunk with care: sharper text and edges than the GPU's own
      // smoothing gives (so that's off here, and the memory with it).
      const SS = 2;
      const out = makeRenderer(undefined, false);
      // At this size the face is shrunk only a little, so its full-size picture alone is sharpest:
      // no blending with the half-size copies the live preview needs.
      for (const t of [face, back]) {
        t.minFilter = LinearFilter;
        t.generateMipmaps = false;
        t.needsUpdate = true;
      }
      try {
        out.setPixelRatio(1);
        out.setSize(w * SS, h * SS, false);
        frame(layout, w / h);
        pose(0, 0);
        out.render(scene, camera);
        // The 3D picture, with the story's heading set above the card, or the link's beside it.
        const picture = document.createElement("canvas");
        picture.width = w;
        picture.height = h;
        const ctx = picture.getContext("2d")!;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(out.domElement, 0, 0, w, h);
        if (layout === "story") storyHeading(ctx, w);
        if (layout === "link") linkHeading(ctx);
        return await new Promise<Blob>((resolve, reject) =>
          picture.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The card couldn’t be drawn."))), type, quality),
        );
      } finally {
        for (const t of [face, back]) {
          t.minFilter = LinearMipmapLinearFilter;
          t.generateMipmaps = true;
          t.needsUpdate = true;
        }
        out.dispose();
        out.forceContextLoss();
        // Back to the preview as it was.
        const size = renderer.getSize(new Vector2());
        frame(layoutNow, size.x / size.y);
        draw();
      }
    },
    dispose() {
      cancelAnimationFrame(frameId);
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      [face, back, shade].forEach((t) => t.dispose());
      renderer.dispose();
    },
  };
}
