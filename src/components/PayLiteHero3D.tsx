import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { Eye, EyeOff, RotateCcw } from 'lucide-react';

type CameraPresetId = 'overview' | 'shield' | 'proof' | 'coins';

interface CameraPreset {
  id: CameraPresetId;
  label: string;
  position: [number, number, number];
  target: [number, number, number];
}

const CAMERA_PRESETS: CameraPreset[] = [
  { id: 'overview', label: 'Overview', position: [0.4, 5.2, 13.8], target: [0.0, 2.35, -0.3] },
  { id: 'shield', label: 'Shield', position: [-1.4, 3.6, 6.9], target: [-0.2, 2.6, 0.9] },
  { id: 'proof', label: 'Proof grid', position: [2.8, 5.1, 6.6], target: [0.85, 3.9, -1.25] },
  { id: 'coins', label: 'Coins', position: [6.5, 4.3, 6.2], target: [3.9, 2.65, -0.25] },
];

function detectSoftwareWebGL(renderer: THREE.WebGLRenderer): boolean {
  try {
    const gl = renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      const str = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(str);
    }
    const base = String(gl.getParameter(gl.RENDERER) || '');
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(base);
  } catch {
    return false;
  }
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function makeRoundedRectShape(width: number, height: number, radius: number): THREE.Shape {
  const s = new THREE.Shape();
  const x = -width / 2;
  const y = -height / 2;
  s.moveTo(x + radius, y);
  s.lineTo(x + width - radius, y);
  s.quadraticCurveTo(x + width, y, x + width, y + radius);
  s.lineTo(x + width, y + height - radius);
  s.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  s.lineTo(x + radius, y + height);
  s.quadraticCurveTo(x, y + height, x, y + height - radius);
  s.lineTo(x, y + radius);
  s.quadraticCurveTo(x, y, x + radius, y);
  return s;
}

function makeSoftShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 60);
  grad.addColorStop(0, 'rgba(35, 50, 108, 0.34)');
  grad.addColorStop(0.5, 'rgba(61, 82, 160, 0.14)');
  grad.addColorStop(1, 'rgba(61, 82, 160, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeSkyBackdropTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, '#E8ECF8');
  grad.addColorStop(0.55, '#D8E1F6');
  grad.addColorStop(1, '#C4D2F0');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  // Subtle luminous studio glow upper-right matching key lighting
  const rad = ctx.createRadialGradient(410, 70, 20, 410, 70, 340);
  rad.addColorStop(0, 'rgba(255, 255, 255, 0.58)');
  rad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = rad;
  ctx.fillRect(0, 0, 512, 512);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeReceiptCardTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 420;
  const ctx = canvas.getContext('2d')!;

  const bg = ctx.createLinearGradient(0, 0, 640, 420);
  bg.addColorStop(0, '#FFFFFF');
  bg.addColorStop(0.55, '#F5F6FD');
  bg.addColorStop(1, '#DDE4F7');
  drawRoundedRect(ctx, 0, 0, 640, 420, 32);
  ctx.fillStyle = bg;
  ctx.fill();

  // Subtle top bar accent
  const topGrad = ctx.createLinearGradient(0, 0, 640, 0);
  topGrad.addColorStop(0, '#3D52A0');
  topGrad.addColorStop(1, '#7091E6');
  drawRoundedRect(ctx, 32, 32, 62, 62, 16);
  ctx.fillStyle = topGrad;
  ctx.fill();

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 34px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('P', 63, 64);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#0F172A';
  ctx.font = '700 28px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText('PayLite', 112, 52);
  ctx.fillStyle = '#64748B';
  ctx.font = '500 20px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText('Lotus Books · ORD-1042', 112, 82);

  // Succeeded pill (high contrast)
  drawRoundedRect(ctx, 424, 36, 182, 50, 25);
  ctx.fillStyle = '#DCFCE7';
  ctx.fill();
  ctx.strokeStyle = '#16A34A';
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.fillStyle = '#14532D';
  ctx.font = '800 22px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Succeeded', 515, 62);

  // Large INR Amount
  ctx.textAlign = 'left';
  ctx.fillStyle = '#0B1224';
  ctx.font = '800 76px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText('₹499.00', 36, 176);

  // Divider
  ctx.strokeStyle = '#CBD5EC';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(36, 224);
  ctx.lineTo(604, 224);
  ctx.stroke();

  // Key metadata rows
  const metaRows: Array<[string, string]> = [
    ['Idempotency key', 'ORD-1042-attempt-1'],
    ['Bank debits taken', '1 debit · Never twice'],
    ['Webhook signature', 'HMAC-SHA256 verified'],
  ];
  metaRows.forEach(([label, val], idx) => {
    const y = 272 + idx * 48;
    ctx.fillStyle = '#475569';
    ctx.font = '600 22px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(label, 36, y);
    ctx.fillStyle = idx === 1 ? '#15803D' : '#0F172A';
    ctx.font = '700 21px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.fillText(val, 604, y);
  });

  // Subtle rim border
  drawRoundedRect(ctx, 2, 2, 636, 416, 30);
  ctx.strokeStyle = 'rgba(255,255,255,0.95)';
  ctx.lineWidth = 4;
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function makeProofTerminalTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 420;
  const ctx = canvas.getContext('2d')!;

  const bg = ctx.createLinearGradient(0, 0, 640, 420);
  bg.addColorStop(0, '#0D1326');
  bg.addColorStop(1, '#1A2444');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 640, 420);

  // Header bar
  ctx.fillStyle = '#E2E8F0';
  ctx.font = '700 24px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('Proof Lab · 100-Request Burst', 34, 48);

  // PASS badge
  drawRoundedRect(ctx, 496, 24, 110, 42, 21);
  ctx.fillStyle = 'rgba(22, 163, 74, 0.22)';
  ctx.fill();
  ctx.strokeStyle = '#22C55E';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#4ADE80';
  ctx.font = '700 20px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.fillText('PASS', 551, 46);

  // Counters
  const counters: Array<[string, string, string]> = [
    ['100', 'SENT', '#93C5FD'],
    ['1', 'PAYMENT', '#E2E8F0'],
    ['1', 'BANK CALL', '#C4B5FD'],
    ['1', 'DEBIT', '#4ADE80'],
  ];
  counters.forEach(([num, label, color], idx) => {
    const x = 34 + idx * 146;
    drawRoundedRect(ctx, x, 84, 134, 92, 14);
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(173,187,218,0.22)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = color;
    ctx.font = '800 36px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText(num, x + 16, 126);

    ctx.fillStyle = '#94A3B8';
    ctx.font = '600 13px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText(label, x + 16, 156);
  });

  // 100 emerald grid tiles (20 x 5)
  const tileW = 24;
  const tileH = 26;
  const gap = 5;
  const startX = 34;
  const startY = 204;
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 20; col++) {
      const tx = startX + col * (tileW + gap);
      const ty = startY + row * (tileH + gap);
      const isFirst = row === 0 && col === 0;
      drawRoundedRect(ctx, tx, ty, tileW, tileH, 5);
      ctx.fillStyle = isFirst ? '#3B82F6' : '#16A34A';
      ctx.fill();
      ctx.fillStyle = isFirst ? '#93C5FD' : '#4ADE80';
      ctx.fillRect(tx + 4, ty + 4, tileW - 8, 4);
    }
  }

  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 16px "JetBrains Mono", monospace';
  ctx.textAlign = 'left';
  ctx.fillText('1× 201 Created  ·  99× 200 Idempotent-Replayed  ·  0 Errors', 34, 386);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function makeMiniPhoneTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  const bg = ctx.createLinearGradient(0, 0, 0, 512);
  bg.addColorStop(0, '#F6F5FC');
  bg.addColorStop(1, '#DCE4F7');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 256, 512);

  // Shield medallion
  drawRoundedRect(ctx, 94, 48, 68, 68, 18);
  ctx.fillStyle = '#3D52A0';
  ctx.fill();
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(114, 83);
  ctx.lineTo(124, 93);
  ctx.lineTo(143, 72);
  ctx.stroke();

  ctx.fillStyle = '#0F172A';
  ctx.textAlign = 'center';
  ctx.font = '700 22px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText('Lotus Books', 128, 148);
  ctx.fillStyle = '#64748B';
  ctx.font = '500 15px "JetBrains Mono", monospace';
  ctx.fillText('ORD-1042', 128, 174);

  ctx.fillStyle = '#0F172A';
  ctx.font = '800 38px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText('₹499.00', 128, 232);

  // Card
  drawRoundedRect(ctx, 20, 266, 216, 172, 18);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = '#D5DCEF';
  ctx.lineWidth = 2;
  ctx.stroke();

  drawRoundedRect(ctx, 36, 290, 184, 42, 10);
  ctx.fillStyle = '#F5F7FD';
  ctx.fill();
  ctx.fillStyle = '#334155';
  ctx.font = '500 14px "JetBrains Mono", monospace';
  ctx.fillText('success@paylite', 128, 316);

  drawRoundedRect(ctx, 36, 352, 184, 48, 12);
  ctx.fillStyle = '#3D52A0';
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 17px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText('Pay ₹499.00', 128, 381);

  ctx.fillStyle = '#475569';
  ctx.font = '500 13px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText('Never charged twice', 128, 424);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeCoinFaceTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(200, 180, 24, 256, 256, 260);
  grad.addColorStop(0, '#FFFFFF');
  grad.addColorStop(0.55, '#DCE3F5');
  grad.addColorStop(1, '#8CA0CE');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  // Outer lathe ring
  ctx.strokeStyle = '#3D52A0';
  ctx.lineWidth = 14;
  ctx.beginPath();
  ctx.arc(256, 256, 206, 0, Math.PI * 2);
  ctx.stroke();

  // Inner embossed groove
  ctx.strokeStyle = '#7091E6';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(256, 256, 174, 0, Math.PI * 2);
  ctx.stroke();

  // Rupee emblem
  ctx.fillStyle = '#3D52A0';
  ctx.font = '800 220px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('₹', 256, 266);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function makeSparkleGeometry(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  const outer = 0.42;
  const inner = 0.13;
  shape.moveTo(0, outer);
  shape.quadraticCurveTo(inner, inner, outer, 0);
  shape.quadraticCurveTo(inner, -inner, 0, -outer);
  shape.quadraticCurveTo(-inner, -inner, -outer, 0);
  shape.quadraticCurveTo(-inner, inner, 0, outer);
  return new THREE.ExtrudeGeometry(shape, {
    depth: 0.12,
    bevelEnabled: true,
    bevelThickness: 0.08,
    bevelSize: 0.055,
    bevelSegments: 5,
    curveSegments: 16,
  });
}

function makeShieldGeometry(): THREE.ExtrudeGeometry {
  const s = new THREE.Shape();
  s.moveTo(0, 1.38);
  s.lineTo(1.08, 0.92);
  s.lineTo(1.08, 0.02);
  s.bezierCurveTo(1.08, -0.78, 0.62, -1.24, 0, -1.52);
  s.bezierCurveTo(-0.62, -1.24, -1.08, -0.78, -1.08, 0.02);
  s.lineTo(-1.08, 0.92);
  s.closePath();

  return new THREE.ExtrudeGeometry(s, {
    depth: 0.24,
    bevelEnabled: true,
    bevelThickness: 0.11,
    bevelSize: 0.08,
    bevelSegments: 5,
    curveSegments: 24,
  });
}

export function PayLiteHero3D({ className = '' }: { className?: string }) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const presetTargetRef = useRef<CameraPreset | null>(null);
  const [activePreset, setActivePreset] = useState<CameraPresetId>('overview');
  const [controlsHidden, setControlsHidden] = useState(false);
  const [contextLost, setContextLost] = useState(false);

  const selectPreset = (preset: CameraPreset) => {
    setActivePreset(preset.id);
    presetTargetRef.current = preset;
  };

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth || 1280;
    const height = container.clientHeight || 560;
    const prefersReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });

    const isSoftwareGl = detectSoftwareWebGL(renderer);
    if (isSoftwareGl) {
      renderer.setPixelRatio(1);
    } else {
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    }

    renderer.setSize(width, height, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    renderer.domElement.setAttribute('role', 'img');
    renderer.domElement.setAttribute(
      'aria-label',
      'Interactive 3D architectural diorama of PayLite stepped plinths, metallic shield, payment receipt card, coin stack, and Proof Lab grid.',
    );

    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setContextLost(true);
    };
    const onContextRestored = () => {
      setContextLost(false);
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    const scene = new THREE.Scene();
    const skyTex = makeSkyBackdropTexture();
    scene.background = skyTex;
    scene.fog = new THREE.Fog('#CFD9F2', 24, 52);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envTarget.texture;
    roomEnv.dispose();
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 80);
    const aspect = width / Math.max(1, height);
    const mobileScale = aspect < 0.85 ? 1.55 : aspect < 1.15 ? 1.25 : 1;
    camera.position.set(
      CAMERA_PRESETS[0].position[0],
      CAMERA_PRESETS[0].position[1] * (mobileScale > 1 ? 1.12 : 1),
      CAMERA_PRESETS[0].position[2] * mobileScale,
    );

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(...CAMERA_PRESETS[0].target);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.enablePan = false;
    controls.minDistance = 5.2;
    controls.maxDistance = 26;
    controls.minPolarAngle = Math.PI * 0.2;
    controls.maxPolarAngle = Math.PI * 0.46;
    controls.minAzimuthAngle = -Math.PI * 0.45;
    controls.maxAzimuthAngle = Math.PI * 0.45;
    controls.update();

    let userDragging = false;
    controls.addEventListener('start', () => {
      userDragging = true;
      presetTargetRef.current = null;
    });
    controls.addEventListener('end', () => {
      userDragging = false;
    });

    // ---------------- Studio Lighting (Directional architectural contrast) ----------------
    const hemi = new THREE.HemisphereLight('#F2F5FF', '#7B8EBE', 0.85);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight('#FFF6EA', 2.25);
    keyLight.position.set(11, 13, 8);
    if (!isSoftwareGl) {
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(2048, 2048);
      keyLight.shadow.camera.near = 2;
      keyLight.shadow.camera.far = 36;
      keyLight.shadow.camera.left = -12;
      keyLight.shadow.camera.right = 12;
      keyLight.shadow.camera.top = 11;
      keyLight.shadow.camera.bottom = -6;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.03;
    }
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight('#6B8BE0', 1.15);
    rimLight.position.set(-10, 6, -7);
    scene.add(rimLight);

    const fillLight = new THREE.DirectionalLight('#E3DDF3', 0.28);
    fillLight.position.set(-6, 4, 11);
    scene.add(fillLight);

    // Track disposable textures/geometries/materials
    const disposables: Array<{ dispose: () => void }> = [skyTex, envTarget];
    const track = <T extends { dispose: () => void }>(item: T): T => {
      disposables.push(item);
      return item;
    };

    const softShadowTex = track(makeSoftShadowTexture());

    // Seamless matte lavender-blue floor plane
    const floorMat = track(
      new THREE.MeshStandardMaterial({
        color: '#CDD7F0',
        roughness: 0.92,
        metalness: 0.0,
      }),
    );
    const floorGeo = track(new THREE.PlaneGeometry(90, 90));
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0;
    floor.receiveShadow = true;
    scene.add(floor);

    // ---------------- Architectural Stepped Plinths (Rich face contrast) ----------------
    const worldGroup = new THREE.Group();
    scene.add(worldGroup);

    const plinthBodyPalette = {
      mist: track(new THREE.MeshStandardMaterial({ color: '#D4DCF2', roughness: 0.72, metalness: 0.04 })),
      lavender: track(new THREE.MeshStandardMaterial({ color: '#BAC8E8', roughness: 0.74, metalness: 0.05 })),
      steel: track(new THREE.MeshStandardMaterial({ color: '#94A6D2', roughness: 0.68, metalness: 0.08 })),
      cap: track(new THREE.MeshStandardMaterial({ color: '#F6F7FE', roughness: 0.52, metalness: 0.04 })),
      indigoTrim: track(new THREE.MeshStandardMaterial({ color: '#3D52A0', roughness: 0.34, metalness: 0.55 })),
    };

    const addPlinth = (
      x: number,
      z: number,
      w: number,
      d: number,
      h: number,
      mat: THREE.Material,
      withTrim = false,
    ) => {
      const g = new THREE.Group();
      const capH = 0.09;
      const bodyH = Math.max(0.2, h - capH);
      const bodyGeo = track(new THREE.BoxGeometry(w, bodyH, d));
      const body = new THREE.Mesh(bodyGeo, mat);
      body.position.y = bodyH / 2;
      body.castShadow = true;
      body.receiveShadow = true;
      g.add(body);

      const capGeo = track(new THREE.BoxGeometry(w + 0.03, capH, d + 0.03));
      const cap = new THREE.Mesh(capGeo, plinthBodyPalette.cap);
      cap.position.y = bodyH + capH / 2;
      cap.castShadow = true;
      cap.receiveShadow = true;
      g.add(cap);

      if (withTrim) {
        const trimGeo = track(new THREE.BoxGeometry(w + 0.05, 0.045, d + 0.05));
        const trim = new THREE.Mesh(trimGeo, plinthBodyPalette.indigoTrim);
        trim.position.y = bodyH - 0.02;
        g.add(trim);
      }

      // Soft ambient grounding shadow on floor
      const shGeo = track(new THREE.PlaneGeometry(w * 1.45, d * 1.45));
      const shMat = track(
        new THREE.MeshBasicMaterial({
          map: softShadowTex,
          transparent: true,
          opacity: 0.42,
          depthWrite: false,
        }),
      );
      const sh = new THREE.Mesh(shGeo, shMat);
      sh.rotation.x = -Math.PI / 2;
      sh.position.y = 0.008;
      g.add(sh);

      g.position.set(x, 0, z);
      worldGroup.add(g);
    };

    // Foundations-inspired asymmetric architectural skyline
    addPlinth(-6.3, -1.3, 2.8, 2.4, 1.55, plinthBodyPalette.mist);
    addPlinth(-4.4, -0.5, 2.35, 2.4, 2.45, plinthBodyPalette.lavender);
    addPlinth(-4.9, -2.5, 2.5, 2.1, 3.65, plinthBodyPalette.steel);
    addPlinth(-2.55, -2.6, 2.25, 2.15, 4.15, plinthBodyPalette.lavender);
    addPlinth(-2.1, 0.45, 2.3, 2.15, 1.35, plinthBodyPalette.mist);
    addPlinth(-0.25, 0.65, 2.4, 2.2, 1.75, plinthBodyPalette.lavender, true);
    addPlinth(-0.1, -1.8, 3.05, 2.55, 2.95, plinthBodyPalette.steel);
    addPlinth(1.15, -1.7, 2.55, 2.25, 3.55, plinthBodyPalette.mist);
    addPlinth(2.15, 0.5, 2.15, 2.0, 1.15, plinthBodyPalette.lavender);
    addPlinth(3.85, -0.55, 2.45, 2.3, 2.2, plinthBodyPalette.mist, true);
    addPlinth(4.45, -2.5, 2.8, 2.25, 3.25, plinthBodyPalette.lavender);
    addPlinth(6.2, -0.25, 2.1, 2.1, 1.45, plinthBodyPalette.steel);
    addPlinth(-1.25, 1.95, 1.65, 1.5, 0.68, plinthBodyPalette.mist);
    addPlinth(1.25, 2.0, 1.75, 1.55, 0.88, plinthBodyPalette.lavender);

    // Helper for floating shadow discs on plinth tops
    const addContactShadow = (parent: THREE.Object3D, x: number, y: number, z: number, sx: number, sz: number, opacity = 0.55) => {
      const geo = track(new THREE.PlaneGeometry(sx, sz));
      const mat = track(
        new THREE.MeshBasicMaterial({
          map: softShadowTex,
          transparent: true,
          opacity,
          depthWrite: false,
        }),
      );
      const disc = new THREE.Mesh(geo, mat);
      disc.rotation.x = -Math.PI / 2;
      disc.position.set(x, y + 0.012, z);
      parent.add(disc);
    };

    // ---------------- Hero Floating Beveled Shield Emblem ----------------
    const shieldGroup = new THREE.Group();
    shieldGroup.position.set(-0.25, 3.35, 0.65);

    const shieldGeo = track(makeShieldGeometry());
    shieldGeo.center();
    const shieldMat = track(
      new THREE.MeshPhysicalMaterial({
        color: '#3D52A0',
        metalness: 0.72,
        roughness: 0.22,
        clearcoat: 0.9,
        clearcoatRoughness: 0.14,
      }),
    );
    const shieldMesh = new THREE.Mesh(shieldGeo, shieldMat);
    shieldMesh.scale.set(0.88, 0.88, 0.88);
    shieldMesh.castShadow = true;
    shieldGroup.add(shieldMesh);

    // Brushed silver outer rim plate
    const rimMat = track(
      new THREE.MeshStandardMaterial({
        color: '#E6ECF9',
        metalness: 0.88,
        roughness: 0.2,
      }),
    );
    const rimMesh = new THREE.Mesh(shieldGeo, rimMat);
    rimMesh.scale.set(0.95, 0.95, 0.45);
    rimMesh.position.z = -0.06;
    shieldGroup.add(rimMesh);

    // Raised crisp checkmark inlaid on shield face
    const checkMat = track(
      new THREE.MeshStandardMaterial({
        color: '#FFFFFF',
        metalness: 0.25,
        roughness: 0.18,
        emissive: '#DCE6FF',
        emissiveIntensity: 0.22,
      }),
    );
    const leftLegGeo = track(new THREE.BoxGeometry(0.17, 0.56, 0.1));
    const leftLeg = new THREE.Mesh(leftLegGeo, checkMat);
    leftLeg.position.set(-0.24, -0.09, 0.23);
    leftLeg.rotation.z = Math.PI * 0.24;
    shieldGroup.add(leftLeg);

    const rightLegGeo = track(new THREE.BoxGeometry(0.17, 0.98, 0.1));
    const rightLeg = new THREE.Mesh(rightLegGeo, checkMat);
    rightLeg.position.set(0.22, 0.08, 0.23);
    rightLeg.rotation.z = -Math.PI * 0.26;
    shieldGroup.add(rightLeg);

    // Subtle glowing periwinkle halo ring orbiting the shield
    const haloGeo = track(new THREE.TorusGeometry(1.42, 0.025, 16, 72));
    const haloMat = track(
      new THREE.MeshStandardMaterial({
        color: '#7091E6',
        metalness: 0.78,
        roughness: 0.22,
        emissive: '#7091E6',
        emissiveIntensity: 0.25,
      }),
    );
    const halo = new THREE.Mesh(haloGeo, haloMat);
    halo.rotation.x = Math.PI * 0.36;
    halo.rotation.y = Math.PI * 0.14;
    shieldGroup.add(halo);

    worldGroup.add(shieldGroup);
    addContactShadow(worldGroup, -0.25, 1.75, 0.65, 2.1, 2.1, 0.52);

    // ---------------- Floating Glass Receipt Card (Left Hero) ----------------
    const cardGroup = new THREE.Group();
    cardGroup.position.set(-3.9, 3.85, -0.2);
    cardGroup.rotation.set(-0.08, 0.26, 0.06);

    const cardTex = track(makeReceiptCardTexture());
    const cardShape = makeRoundedRectShape(3.15, 2.08, 0.18);
    const cardBodyGeo = track(
      new THREE.ExtrudeGeometry(cardShape, {
        depth: 0.075,
        bevelEnabled: true,
        bevelThickness: 0.03,
        bevelSize: 0.025,
        bevelSegments: 4,
      }),
    );
    cardBodyGeo.center();
    const cardBodyMat = track(
      new THREE.MeshPhysicalMaterial({
        color: '#E9EEF9',
        metalness: 0.12,
        roughness: 0.14,
        transmission: isSoftwareGl ? 0 : 0.35,
        thickness: 0.2,
        ior: 1.45,
        clearcoat: 1.0,
        clearcoatRoughness: 0.08,
      }),
    );
    const cardBody = new THREE.Mesh(cardBodyGeo, cardBodyMat);
    cardBody.castShadow = true;
    cardGroup.add(cardBody);

    const cardFaceGeo = track(new THREE.PlaneGeometry(3.04, 1.98));
    const cardFaceMat = track(
      new THREE.MeshBasicMaterial({
        map: cardTex,
      }),
    );
    const cardFace = new THREE.Mesh(cardFaceGeo, cardFaceMat);
    cardFace.position.z = 0.072;
    cardGroup.add(cardFace);

    const cardBack = new THREE.Mesh(
      cardFaceGeo,
      track(new THREE.MeshStandardMaterial({ color: '#9EB1D9', roughness: 0.32, metalness: 0.35 })),
    );
    cardBack.rotation.y = Math.PI;
    cardBack.position.z = -0.07;
    cardGroup.add(cardBack);

    worldGroup.add(cardGroup);
    addContactShadow(worldGroup, -3.9, 2.45, -0.2, 2.4, 1.2, 0.5);

    // ---------------- Proof Lab Dark Glass Terminal (Upper Center-Right) ----------------
    const terminalMountGroup = new THREE.Group();
    terminalMountGroup.position.set(1.25, 3.55, -1.75);

    // Brushed cylindrical pedestal neck
    const neckGeo = track(new THREE.CylinderGeometry(0.46, 0.56, 0.62, 32));
    const neckMat = track(
      new THREE.MeshStandardMaterial({
        color: '#B5C2DF',
        metalness: 0.85,
        roughness: 0.26,
      }),
    );
    const neck = new THREE.Mesh(neckGeo, neckMat);
    neck.position.y = 0.31;
    neck.castShadow = true;
    terminalMountGroup.add(neck);
    addContactShadow(terminalMountGroup, 0, 0, 0, 1.5, 1.5, 0.48);

    const screenHolder = new THREE.Group();
    screenHolder.position.set(0, 1.48, 0.14);
    screenHolder.rotation.set(-0.22, -0.18, 0.03);

    const bezelShape = makeRoundedRectShape(3.05, 1.98, 0.14);
    const bezelGeo = track(
      new THREE.ExtrudeGeometry(bezelShape, {
        depth: 0.11,
        bevelEnabled: true,
        bevelThickness: 0.03,
        bevelSize: 0.025,
        bevelSegments: 3,
      }),
    );
    bezelGeo.center();
    const bezelMat = track(
      new THREE.MeshPhysicalMaterial({
        color: '#0F172A',
        metalness: 0.55,
        roughness: 0.24,
        clearcoat: 0.85,
        clearcoatRoughness: 0.15,
      }),
    );
    const bezel = new THREE.Mesh(bezelGeo, bezelMat);
    bezel.castShadow = true;
    screenHolder.add(bezel);

    const termTex = track(makeProofTerminalTexture());
    const termFaceGeo = track(new THREE.PlaneGeometry(2.86, 1.82));
    const termFaceMat = track(
      new THREE.MeshStandardMaterial({
        map: termTex,
        emissiveMap: termTex,
        emissive: '#FFFFFF',
        emissiveIntensity: 0.32,
        roughness: 0.2,
        metalness: 0.1,
      }),
    );
    const termFace = new THREE.Mesh(termFaceGeo, termFaceMat);
    termFace.position.z = 0.09;
    screenHolder.add(termFace);

    terminalMountGroup.add(screenHolder);
    worldGroup.add(terminalMountGroup);

    // ---------------- Brushed Metallic INR Coin Towers + Floating Coin ----------------
    const coinFaceTex = track(makeCoinFaceTexture());
    const coinEdgeMat = track(
      new THREE.MeshStandardMaterial({
        color: '#CBD6F0',
        metalness: 0.92,
        roughness: 0.22,
      }),
    );
    const coinFaceMat = track(
      new THREE.MeshStandardMaterial({
        map: coinFaceTex,
        metalness: 0.82,
        roughness: 0.24,
      }),
    );
    const coinGeo = track(new THREE.CylinderGeometry(0.68, 0.68, 0.16, 40));

    const stackGroup = new THREE.Group();
    stackGroup.position.set(3.85, 2.2, -0.55);

    const stackCount = 7;
    for (let i = 0; i < stackCount; i++) {
      const coin = new THREE.Mesh(coinGeo, [coinEdgeMat, coinFaceMat, coinFaceMat]);
      coin.position.y = 0.08 + i * 0.168;
      coin.position.x = i % 2 === 0 ? 0.015 : -0.015;
      coin.rotation.y = i * 0.45;
      coin.castShadow = true;
      coin.receiveShadow = true;
      stackGroup.add(coin);
    }
    addContactShadow(stackGroup, 0, 0, 0, 1.9, 1.9, 0.55);

    // Secondary short coin stack next to it
    const smallStack = new THREE.Group();
    smallStack.position.set(-0.62, 0, 0.58);
    for (let i = 0; i < 3; i++) {
      const coin = new THREE.Mesh(coinGeo, [coinEdgeMat, coinFaceMat, coinFaceMat]);
      coin.scale.set(0.62, 0.85, 0.62);
      coin.position.y = 0.068 + i * 0.145;
      coin.rotation.y = i * 0.7 + 0.3;
      coin.castShadow = true;
      smallStack.add(coin);
    }
    addContactShadow(smallStack, 0, 0, 0, 1.1, 1.1, 0.42);
    stackGroup.add(smallStack);

    worldGroup.add(stackGroup);

    // Floating hero rupee coin hovering upright facing forward (₹ upright!)
    const heroCoinGroup = new THREE.Group();
    heroCoinGroup.position.set(4.05, 4.42, -0.35);
    const heroCoinFaceGeo = track(new THREE.CircleGeometry(0.77, 48));
    const heroCoinRimMat = track(new THREE.MeshStandardMaterial({ color: '#5A76CA', metalness: 0.88, roughness: 0.2 }));
    const heroCoinBody = new THREE.Mesh(
      track(new THREE.CylinderGeometry(0.79, 0.79, 0.2, 48)),
      heroCoinRimMat,
    );
    heroCoinBody.rotation.x = Math.PI / 2;
    heroCoinBody.castShadow = true;
    heroCoinGroup.add(heroCoinBody);

    const heroCoinFrontMat = track(
      new THREE.MeshStandardMaterial({
        map: coinFaceTex,
        metalness: 0.55,
        roughness: 0.28,
      }),
    );
    const heroCoinFront = new THREE.Mesh(heroCoinFaceGeo, heroCoinFrontMat);
    heroCoinFront.position.z = 0.104;
    heroCoinGroup.add(heroCoinFront);
    const heroCoinBack = new THREE.Mesh(heroCoinFaceGeo, heroCoinFrontMat);
    heroCoinBack.rotation.y = Math.PI;
    heroCoinBack.position.z = -0.104;
    heroCoinGroup.add(heroCoinBack);
    heroCoinGroup.rotation.y = -0.26;
    worldGroup.add(heroCoinGroup);

    // ---------------- Mini Checkout Phone Slab (Lower Right Plinth) ----------------
    const phoneGroup = new THREE.Group();
    phoneGroup.position.set(2.38, 1.15, 0.52);
    phoneGroup.rotation.y = -0.38;

    const phoneShape = makeRoundedRectShape(0.84, 1.62, 0.12);
    const phoneGeo = track(
      new THREE.ExtrudeGeometry(phoneShape, {
        depth: 0.06,
        bevelEnabled: true,
        bevelThickness: 0.02,
        bevelSize: 0.015,
        bevelSegments: 3,
      }),
    );
    phoneGeo.center();
    const phoneBody = new THREE.Mesh(phoneGeo, bezelMat);
    phoneBody.position.y = 0.84;
    phoneBody.castShadow = true;
    phoneGroup.add(phoneBody);

    const phoneTex = track(makeMiniPhoneTexture());
    const phoneScreen = new THREE.Mesh(
      track(new THREE.PlaneGeometry(0.76, 1.5)),
      track(new THREE.MeshStandardMaterial({ map: phoneTex, roughness: 0.22, metalness: 0.06 })),
    );
    phoneScreen.position.set(0, 0.84, 0.052);
    phoneGroup.add(phoneScreen);
    addContactShadow(phoneGroup, 0, 0, 0, 1.1, 0.65, 0.48);

    worldGroup.add(phoneGroup);

    // ---------------- Sculpted Floating Metallic Sparkle Diamonds ----------------
    const sparkleGeo = track(makeSparkleGeometry());
    sparkleGeo.center();
    const sparkleMatBlue = track(
      new THREE.MeshPhysicalMaterial({
        color: '#7091E6',
        metalness: 0.88,
        roughness: 0.12,
        clearcoat: 1.0,
        clearcoatRoughness: 0.08,
      }),
    );
    const sparkleMatSilver = track(
      new THREE.MeshPhysicalMaterial({
        color: '#DDE5FA',
        metalness: 0.94,
        roughness: 0.1,
        clearcoat: 1.0,
      }),
    );

    const sparkleSpecs: Array<{ pos: [number, number, number]; scale: number; mat: THREE.Material; speed: number; phase: number }> = [
      { pos: [-1.72, 5.15, 0.1], scale: 0.92, mat: sparkleMatBlue, speed: 1.05, phase: 0 },
      { pos: [-5.75, 4.92, -0.25], scale: 0.66, mat: sparkleMatSilver, speed: 1.35, phase: 1.4 },
      { pos: [3.05, 5.2, -0.4], scale: 0.72, mat: sparkleMatBlue, speed: 0.9, phase: 2.3 },
      { pos: [5.48, 3.85, 0.15], scale: 0.58, mat: sparkleMatSilver, speed: 1.2, phase: 3.7 },
      { pos: [-5.9, 3.2, -0.45], scale: 0.54, mat: sparkleMatBlue, speed: 1.0, phase: 4.5 },
    ];
    const sparkles = sparkleSpecs.map((spec) => {
      const m = new THREE.Mesh(sparkleGeo, spec.mat);
      m.position.set(...spec.pos);
      m.scale.setScalar(spec.scale);
      worldGroup.add(m);
      return { mesh: m, baseY: spec.pos[1], speed: spec.speed, phase: spec.phase };
    });

    // Subtle pointer parallax
    const pointerTarget = { x: 0, y: 0 };
    const pointerCurrent = { x: 0, y: 0 };
    const onPointerMove = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      pointerTarget.x = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
      pointerTarget.y = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });

    // ResizeObserver for crisp responsive viewport updates
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(1, Math.floor(entry.contentRect.width));
        const h = Math.max(1, Math.floor(entry.contentRect.height));
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h, false);
      }
    });
    ro.observe(container);

    // Reusable scratch vectors (zero per-frame allocations)
    const desiredPos = new THREE.Vector3();
    const desiredTarget = new THREE.Vector3();

    let disposed = false;
    let rafId = 0;
    let timerId = 0;
    const startMs = performance.now();
    const gl = renderer.getContext();

    const afterDraw = (cb: () => void) => {
      if (disposed) return;
      if (!isSoftwareGl) {
        rafId = window.requestAnimationFrame(cb);
        return;
      }
      // Pace software WebGL frames so main thread & browser input stay responsive
      if (gl instanceof WebGL2RenderingContext) {
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        if (sync) {
          gl.flush();
          const poll = () => {
            if (disposed) {
              gl.deleteSync(sync);
              return;
            }
            const status = gl.clientWaitSync(sync, 0, 0);
            if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) {
              gl.deleteSync(sync);
              timerId = window.setTimeout(cb, 80);
            } else {
              timerId = window.setTimeout(poll, 16);
            }
          };
          timerId = window.setTimeout(poll, 16);
          return;
        }
      }
      timerId = window.setTimeout(cb, 120);
    };

    const tick = () => {
      if (disposed) return;
      const t = prefersReducedMotion ? 0 : (performance.now() - startMs) * 0.001;

      // Gentle ambient sculptural breathing
      shieldGroup.position.y = 3.35 + Math.sin(t * 1.15) * 0.14;
      shieldGroup.rotation.y = Math.sin(t * 0.55) * 0.18;
      halo.rotation.z = t * 0.35;

      cardGroup.position.y = 3.85 + Math.sin(t * 0.95 + 0.8) * 0.12;
      cardGroup.rotation.y = 0.24 + Math.sin(t * 0.5) * 0.06;

      heroCoinGroup.position.y = 4.42 + Math.sin(t * 1.1 + 1.9) * 0.13;
      heroCoinGroup.rotation.y = -0.26 + Math.sin(t * 0.65) * 0.28;

      screenHolder.position.y = 1.48 + Math.sin(t * 0.85 + 2.4) * 0.06;

      for (const s of sparkles) {
        s.mesh.position.y = s.baseY + Math.sin(t * s.speed + s.phase) * 0.14;
        s.mesh.rotation.y = t * 0.7 + s.phase;
        s.mesh.rotation.z = Math.sin(t * 0.8 + s.phase) * 0.18;
      }

      // Smooth pointer parallax drift when idle
      if (!userDragging && !presetTargetRef.current && !prefersReducedMotion) {
        pointerCurrent.x += (pointerTarget.x - pointerCurrent.x) * 0.04;
        pointerCurrent.y += (pointerTarget.y - pointerCurrent.y) * 0.04;
        worldGroup.rotation.y = pointerCurrent.x * 0.06;
        worldGroup.rotation.x = pointerCurrent.y * 0.025;
      }

      // Smooth preset camera transitions
      if (presetTargetRef.current) {
        desiredPos.set(...presetTargetRef.current.position);
        desiredTarget.set(...presetTargetRef.current.target);
        camera.position.lerp(desiredPos, 0.08);
        controls.target.lerp(desiredTarget, 0.08);
        if (camera.position.distanceTo(desiredPos) < 0.04 && controls.target.distanceTo(desiredTarget) < 0.04) {
          presetTargetRef.current = null;
        }
      }

      controls.update();
      renderer.render(scene, camera);

      if (!prefersReducedMotion) {
        afterDraw(tick);
      } else {
        rafId = 0;
      }
    };

    // Draw initial frame synchronously so canvas is immediately crisp
    tick();

    // If reduced motion is enabled, re-render on orbit interaction only
    if (prefersReducedMotion) {
      const onChange = () => {
        if (!disposed) renderer.render(scene, camera);
      };
      controls.addEventListener('change', onChange);
    }

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
      window.removeEventListener('pointermove', onPointerMove);
      ro.disconnect();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      controls.dispose();
      for (const d of disposables) {
        d.dispose();
      }
      renderer.dispose();
    };
  }, []);

  return (
    <div className={`relative w-full overflow-hidden ${className}`}>
      <div ref={mountRef} className="w-full h-full cursor-grab active:cursor-grabbing" />

      {contextLost && (
        <div className="absolute inset-0 flex items-center justify-center bg-[#E4E8F6] text-sm font-medium text-[#2F428A]">
          Restoring 3D scene…
        </div>
      )}

      {/* Unobtrusive collapsible view bar (zero backdrop-filter over WebGL) */}
      <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-3">
        <div className="pointer-events-auto inline-flex max-w-full items-center gap-0.5 sm:gap-1 overflow-x-auto rounded-full border border-[#C6D2EC] bg-[rgba(255,255,255,0.92)] p-1 shadow-md">
          {!controlsHidden && (
            <>
              {CAMERA_PRESETS.map((preset) => {
                const active = activePreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => selectPreset(preset)}
                    className={`rounded-full px-2.5 sm:px-3 py-1.5 text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-[#3D52A0] text-white'
                        : 'text-[#334155] hover:bg-[#ECEFF9] hover:text-[#0F172A]'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => selectPreset(CAMERA_PRESETS[0])}
                aria-label="Reset camera view"
                title="Reset camera view"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#475569] hover:bg-[#ECEFF9] hover:text-[#0F172A] cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setControlsHidden((h) => !h)}
            aria-label={controlsHidden ? 'Show 3D camera controls' : 'Hide 3D camera controls'}
            className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 sm:px-2.5 py-1.5 text-[11px] sm:text-xs font-medium text-[#475569] hover:bg-[#ECEFF9] hover:text-[#0F172A] cursor-pointer"
          >
            {controlsHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            <span>{controlsHidden ? 'Views' : 'Hide'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
