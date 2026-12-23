import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { THEMES } from '../themes.js';

// 轻量模式：所有设备统一使用
const LIGHT = true;
const TREE_HEIGHT = 13;
const TREE_RADIUS = 5;
const TURNS = 7;
const PHOTO_COUNT = 8;

// 开场动画各阶段的结束时间（秒，从点击开始算）
const T_FLY = 1.1; // 星星飞入
const T_RING = 2.0; // 落地画环
const T_BUILD = 5.2; // 螺旋生成树（画树回调，实际耗时 5.2-2.0=3.2s，与后面呼吸节奏更连贯）
const T_SCATTER = 3.6; // 照片提前散落浮现（树长到一半时开始）
const T_HEART = 5.9; // 变成爱心
const T_PHOTOS = 9.5; // 照片浮现并悬挂（散落+挂树，比最初 11s 略快）
const T_TEXT = 10.5; // 文字淡入

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const easeOut = (v) => 1 - Math.pow(1 - v, 3);

function makeGlowTexture() {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.6)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// 圣诞主题拍立得照片：横图白边卡片，照片区加载真实照片（photos/photoN.jpg）
// 预加载 8 张真实照片，避免重复创建 Image
const _photoImgs = [];
for (let i = 0; i < PHOTO_COUNT; i++) {
  const img = new Image();
  img.src = `photos/photo${i}.jpg`;
  _photoImgs.push(img);
}

// 每张拍立得下边框的文案（顺序对应 photo0~photo7）
const CAPTIONS = [
  '来来来，地狱牌烧烤趁热吃',   // 烧烤
  '就这样，别动，拍一张！',     // 随便
  '美的美的~',                  // 雪人
  '我们许的愿，会实现吗？',     // 一元
  '进来喝一杯再回人间。',       // 豹纹
  '今天也要整整齐齐~',          // 格间
  '软软糯糯，rua 一下~~',       // 狐狸
  '睡衣派对~请来我家做客',      // 绒绒
];

// 拍立得纹理重绘回调集合（字体加载完成后统一触发，避免首次渲染字体未就绪）
const _polaroidRedraws = [];

function makePolaroidTexture(i) {
  const W = 2048; // 横图：宽（高分辨率，手机 Retina 屏清晰）
  const H = 1451; // 高（约 1.41 : 1）
  const border = 75; // 白边
  const pw = W - border * 2; // 照片区宽
  const ph = H - border - 181; // 照片区高（底部留白边写字）
  const px = border;
  const py = border;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  const img = _photoImgs[i];
  const draw = () => {
    // 拍立得白底（暖米白，亮度压到 Bloom 阈值以下消除泛光）
    ctx.fillStyle = '#EFEFEA';
    ctx.fillRect(0, 0, W, H);
    // 照片区：等比裁切填满（cover），不变形
    ctx.save();
    ctx.beginPath();
    ctx.rect(px, py, pw, ph);
    ctx.clip();
    if (img && img.complete && img.naturalWidth > 0) {
      const iw = img.naturalWidth;
      const ih = img.naturalHeight;
      const scale = Math.max(pw / iw, ph / ih); // cover：取较大缩放填满
      const dw = iw * scale;
      const dh = ih * scale;
      const dx = px + (pw - dw) / 2; // 居中
      const dy = py + (ph - dh) / 2;
      ctx.drawImage(img, dx, dy, dw, dh);
    } else {
      // 未加载完成：占位浅米白（与拍立得白边一致，避免黑块观感）
      ctx.fillStyle = '#E8E4DA';
      ctx.fillRect(px, py, pw, ph);
    }
    ctx.restore();
    // 下边框文案：靠左对齐、站酷快乐体（圆润可爱）
    ctx.fillStyle = '#4a4a4a';
    ctx.font = "75px 'ZCOOL KuaiLe', 'Segoe Script', cursive";
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(CAPTIONS[i], border, H - 107);
    tex.needsUpdate = true;
  };
  _polaroidRedraws.push(draw);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  draw();
  // 图片加载完成后重绘
  if (img && !img.complete) {
    img.onload = draw;
  } else if (img && img.complete && img.naturalWidth > 0) {
    draw();
  }
  return tex;
}

function makeBackground(theme, imageTex = null, imageOpacity = 0, texAspect = 1) {
  const geo = new THREE.PlaneGeometry(1, 1);
  const mat = new THREE.ShaderMaterial({
    depthWrite: false,
    depthTest: false,
    uniforms: {
      top: { value: new THREE.Color(theme.bgTop) },
      bottom: { value: new THREE.Color(theme.bgBottom) },
      glow: { value: new THREE.Color(theme.glow) },
      uImage: { value: imageTex },
      uOpacity: { value: imageOpacity },
      uTexAspect: { value: texAspect }, // 图片宽高比 (w/h)
      uPlaneAspect: { value: 1 }, // 当前平面宽高比（resize 时更新，用于 cover 裁切）
      uFocusX: { value: 0.5 }, // 焦点x（图内0~1，始终对准画面正中）
      uFocusY: { value: 0.5 }, // 焦点y（0=图顶部，1=图底部）
      uAlignTop: { value: 0 }, // 0=居中cover（横图），1=顶部对齐裁底部（竖图）
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 top;
      uniform vec3 bottom;
      uniform vec3 glow;
      uniform sampler2D uImage;
      uniform float uOpacity;
      uniform float uTexAspect;
      uniform float uPlaneAspect;
      uniform float uFocusX;
      uniform float uFocusY;
      uniform float uAlignTop; // 0=居中居中（横图cover），1=顶部对齐只裁底部（竖图）
      varying vec2 vUv;
      void main() {
        // 底色：上下渐变
        vec3 c = mix(bottom, top, smoothstep(0.0, 1.0, vUv.y));
        // 中心微光
        float d = distance(vUv, vec2(0.5, 0.55));
        float g = smoothstep(0.5, 0.0, d) * 0.09;
        c += glow * g;
        // 图片未加载时（uOpacity≈0），混入粉色柔光兜底，避免黑屏
        if (uOpacity <= 0.001) {
          c = mix(c, glow, 0.42 * (1.0 - d * 1.5));
        }
        // 图片背景：
        //   uAlignTop=0（横图）：等比 cover 居中裁切
        //   uAlignTop=1（竖图）：顶部对齐 + 等比不变形 + 底部单侧裁切（对齐由纹理 offset/repeat 在JS层完成，这里直接满幅采样）
        if (uOpacity > 0.001) {
          float screenAR = uPlaneAspect;   // 屏幕宽高比 w/h
          float imgAR = uTexAspect;        // 图宽高比 w/h
          if (uAlignTop > 0.5) {
            // 竖图：纹理已在 JS 层设好 offset/repeat（顶部对齐、底部裁切），直接按 vUv 采样
            vec2 uv = vUv;
            if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
              vec4 img = texture2D(uImage, uv);
              c = mix(c, img.rgb, uOpacity * img.a);
            }
          } else {
            // 横图：等比 cover 居中
            float whRatio = screenAR / imgAR;
            vec2 sc;
            if (imgAR > screenAR) { sc = vec2(1.0, screenAR / imgAR); }
            else { sc = vec2(imgAR / screenAR, 1.0); }
            vec2 offset = vec2(uFocusX - 0.5, uFocusY - 0.5) * (1.0 - sc);
            vec2 uv = (vUv - 0.5) * sc + 0.5 + offset;
            if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
              vec4 img = texture2D(uImage, uv);
              c = mix(c, img.rgb, uOpacity * img.a);
            }
          }
        }
        gl_FragColor = vec4(c, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  mesh.userData.bgMat = mat;
  return mesh;
}

function makeStars(texture, count = 260) {
  const pos = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const r = 70;
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(THREE.MathUtils.randFloat(0.05, 0.95));
    pos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    pos[i * 3 + 1] = r * Math.cos(phi) * 0.6 + 20;
    pos[i * 3 + 2] = -Math.abs(r * Math.sin(phi) * Math.sin(theta)) - 10;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({
    color: '#FFFFFF',
    size: 0.35,
    map: texture,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  return new THREE.Points(geo, mat);
}

function makeSparkles(texture, color, count = 220) {
  const pos = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = THREE.MathUtils.randFloatSpread(26);
    pos[i * 3 + 1] = Math.random() * 18;
    pos[i * 3 + 2] = THREE.MathUtils.randFloatSpread(26);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({
    color,
    size: 0.16,
    map: texture,
    transparent: true,
    opacity: 0.7,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  return new THREE.Points(geo, mat);
}

// 环绕星尘带（方案B）：围绕树一圈缓慢漂浮的金粉/樱花光点，填满树外围空间
function makeOrbitDust(texture, color, color2, count = 160) {
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const c1 = new THREE.Color(color);
  const c2 = new THREE.Color(color2);
  const tmp = new THREE.Color();
  for (let i = 0; i < count; i++) {
    // 椭圆环：半径 5.5~9，高度 1~14，覆盖树周围一圈
    const ang = (i / count) * Math.PI * 2 + THREE.MathUtils.randFloat(-0.15, 0.15);
    const radius = 5.5 + THREE.MathUtils.randFloat(0, 3.5);
    const y = 1 + Math.random() * 13;
    pos[i * 3] = Math.cos(ang) * radius;
    pos[i * 3 + 1] = y;
    pos[i * 3 + 2] = Math.sin(ang) * radius;
    // 金粉 ↔ 樱花粉 混合
    tmp.copy(c1).lerp(c2, Math.random());
    col[i * 3] = tmp.r;
    col[i * 3 + 1] = tmp.g;
    col[i * 3 + 2] = tmp.b;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mat = new THREE.PointsMaterial({
    size: 0.24,
    map: texture,
    vertexColors: true,
    transparent: true,
    opacity: 0.65,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  return new THREE.Points(geo, mat);
}

// 螺旋树上某一点的位置：t 为 0（树脚）到 1（树顶）
function helixPoint(t, angleOffset, out = 0) {
  const r = TREE_RADIUS * Math.pow(1 - t, 0.9) + 0.12 + out;
  const a = t * TURNS * Math.PI * 2 + angleOffset;
  return new THREE.Vector3(Math.cos(a) * r, t * TREE_HEIGHT + 0.3, Math.sin(a) * r);
}

// 按高度从低到高排序，开场时用 drawRange 从下往上逐层显示
function sortByHeight(geo) {
  const arr = geo.attributes.position.array;
  const n = arr.length / 3;
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => arr[a * 3 + 1] - arr[b * 3 + 1]);
  const out = new Float32Array(n * 3);
  idx.forEach((src, i) => {
    out[i * 3] = arr[src * 3];
    out[i * 3 + 1] = arr[src * 3 + 1];
    out[i * 3 + 2] = arr[src * 3 + 2];
  });
  geo.setAttribute('position', new THREE.BufferAttribute(out, 3));
  return n;
}

// 连续的发光丝带线，让螺旋结构清晰可见
function makeRibbonLine(color, angleOffset, opacity) {
  const pts = [];
  const seg = 900;
  for (let i = 0; i <= seg; i++) {
    pts.push(helixPoint(i / seg, angleOffset));
  }
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  const mat = new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  return new THREE.Line(geo, mat);
}

function makeRibbon(texture, color, angleOffset, count, size, opacity) {
  const pos = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const t = Math.random();
    const width = 0.3;
    const p = helixPoint(t, angleOffset, THREE.MathUtils.randFloatSpread(width));
    pos[i * 3] = p.x + THREE.MathUtils.randFloatSpread(0.1);
    pos[i * 3 + 1] = p.y + THREE.MathUtils.randFloatSpread(0.1);
    pos[i * 3 + 2] = p.z + THREE.MathUtils.randFloatSpread(0.1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const n = sortByHeight(geo);
  const mat = new THREE.PointsMaterial({
    color,
    size,
    map: texture,
    transparent: true,
    opacity,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geo, mat);
  points.userData.total = n;
  return points;
}

function makeFill(texture, color, count) {
  const pos = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const t = Math.random();
    const rMax = TREE_RADIUS * Math.pow(1 - t, 0.9) * 0.92;
    const r = Math.sqrt(Math.random()) * rMax;
    const a = Math.random() * Math.PI * 2;
    pos[i * 3] = Math.cos(a) * r;
    pos[i * 3 + 1] = t * TREE_HEIGHT + 0.3 + THREE.MathUtils.randFloatSpread(0.15);
    pos[i * 3 + 2] = Math.sin(a) * r;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const n = sortByHeight(geo);
  const mat = new THREE.PointsMaterial({
    color,
    size: 0.08,
    map: texture,
    transparent: true,
    opacity: 0.4,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geo, mat);
  points.userData.total = n;
  return points;
}

function heartXY(t) {
  const x = 16 * Math.pow(Math.sin(t), 3);
  const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
  return [x, y];
}

const HEART_Y = TREE_HEIGHT + 1.75;

function makeHeart(texture, color, count = 900) {
  const s = 0.085;
  const pos = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const t = Math.random() * Math.PI * 2;
    const k = 0.15 + 0.85 * Math.pow(Math.random(), 0.35); // 边缘密、内部也有闪粉
    const [hx, hy] = heartXY(t);
    pos[i * 3] = hx * s * k;
    pos[i * 3 + 1] = hy * s * k + HEART_Y;
    pos[i * 3 + 2] = THREE.MathUtils.randFloatSpread(0.35);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({
    color,
    size: 0.17,
    map: texture,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  return new THREE.Points(geo, mat);
}

function makeGlowSprite(texture, color, scale, opacity) {
  const mat = new THREE.SpriteMaterial({
    map: texture,
    color,
    transparent: true,
    opacity,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(scale, scale, 1);
  return sprite;
}

function makeOrnaments(theme, count = 24) {
  const geo = new THREE.SphereGeometry(1, 18, 14);
  const mat = new THREE.MeshStandardMaterial({ color: '#FFFFFF', metalness: 0.85, roughness: 0.3, envMapIntensity: 0.7 });
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const color = new THREE.Color();
  for (let i = 0; i < count; i++) {
    const t = (i + 0.5) / count;
    const p = helixPoint(t, i % 2 ? 0 : Math.PI, 0.32);
    const r = THREE.MathUtils.randFloat(0.15, 0.23);
    m.compose(p, q, new THREE.Vector3(r, r, r));
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, color.set(theme.ornaments[i % theme.ornaments.length]));
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.instanceColor.needsUpdate = true;
  return mesh;
}

function makeRings(theme) {
  const group = new THREE.Group();
  const radii = [6.2, 7.8, 9.4];
  const opacity = [0.3, 0.18, 0.1];
  radii.forEach((r, i) => {
    const geo = new THREE.RingGeometry(r, r + 0.07, 96);
    const mat = new THREE.MeshBasicMaterial({
      color: theme.ring,
      transparent: true,
      opacity: opacity[i],
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(geo, mat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.02;
    group.add(ring);
  });
  return group;
}

// ===== 立体圣诞元素（挂树点缀，最终也挂到树枝上） =====

const PROP_COLORS = {
  gift: ['#D9414B', '#E9B64A', '#3E8E5A', '#F26BA8'],
  ribbon: ['#F7D794', '#F7C6DA', '#FFFFFF'],
  hat: '#D9414B', santaWhite: '#F5F0EA',
  candy: ['#E63946', '#FFFFFF'],
  star: '#FFD27A', snowflake: '#FFFFFF',
};

// 礼物盒：盒子 + 十字丝带 + 顶部蝴蝶结
function makeGift() {
  const g = new THREE.Group();
  const giftColor = PROP_COLORS.gift[Math.floor(Math.random() * 4)];
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: giftColor, metalness: 0.2, roughness: 0.5, envMapIntensity: 0.8 })
  );
  g.add(box);
  const ribbonColor = PROP_COLORS.ribbon[Math.floor(Math.random() * 3)];
  const ribbonMat = new THREE.MeshStandardMaterial({ color: ribbonColor, metalness: 0.3, roughness: 0.4, envMapIntensity: 0.8 });
  const r1 = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.04, 1.04), ribbonMat);
  const r2 = new THREE.Mesh(new THREE.BoxGeometry(1.04, 1.04, 0.16), ribbonMat);
  g.add(r1, r2);
  const bowMat = new THREE.MeshStandardMaterial({ color: ribbonColor, metalness: 0.3, roughness: 0.4, envMapIntensity: 0.8 });
  const b1 = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 10), bowMat);
  b1.position.set(0.28, 0.55, 0);
  b1.scale.set(1, 0.7, 0.8);
  const b2 = b1.clone(); b2.position.x = -0.28;
  const knot = new THREE.Mesh(new THREE.SphereGeometry(0.12, 10, 8), bowMat);
  knot.position.set(0, 0.52, 0);
  g.add(b1, b2, knot);
  return g;
}

// 圣诞帽：圆锥 + 白绒球 + 白绒边
function makeHat() {
  const g = new THREE.Group();
  const cone = new THREE.Mesh(
    new THREE.ConeGeometry(0.6, 1.15, 20),
    new THREE.MeshStandardMaterial({ color: PROP_COLORS.hat, metalness: 0.05, roughness: 0.5, envMapIntensity: 0.8 })
  );
  cone.position.y = 0.2;
  cone.rotation.z = 0.12;
  g.add(cone);
  const white = new THREE.MeshStandardMaterial({ color: PROP_COLORS.santaWhite, metalness: 0.05, roughness: 0.7 });
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.2, 14, 12), white);
  ball.position.set(Math.sin(0.12) * 0.78, 0.78, 0);
  g.add(ball);
  const brim = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.14, 12, 24), white);
  brim.rotation.x = Math.PI / 2;
  brim.position.y = -0.18;
  g.add(brim);
  return g;
}

// 拐杖糖：弯钩 + 直柄，红白条纹
function makeCandy() {
  const g = new THREE.Group();
  const thick = 0.26; // 加粗，更实心
  const hookMat = new THREE.MeshStandardMaterial({ color: '#E63946', metalness: 0.15, roughness: 0.4, envMapIntensity: 0.8 });
  const hook = new THREE.Mesh(new THREE.TorusGeometry(0.4, thick / 2, 10, 24, Math.PI), hookMat);
  const stick = new THREE.Mesh(new THREE.CylinderGeometry(thick / 2, thick / 2, 1.2, 12), hookMat);
  stick.position.y = -0.6;
  g.add(hook, stick);
  const white = new THREE.MeshStandardMaterial({ color: '#FFFFFF', metalness: 0.1, roughness: 0.4 });
  for (let i = 0; i < 3; i++) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(thick / 2 + 0.01, 0.035, 6, 16), white);
    ring.position.y = -0.25 - i * 0.3;
    g.add(ring);
  }
  g.rotation.z = 0.6;
  return g;
}

// 立体星星：两个五角星平面十字相交，金色
function makeStarProp() {
  const g = new THREE.Group();
  const shape = new THREE.Shape();
  const R = 0.6, r = 0.24;
  for (let i = 0; i < 5; i++) {
    const a1 = (i * 2 * Math.PI) / 5 - Math.PI / 2;
    const a2 = a1 + Math.PI / 5;
    shape.lineTo(Math.cos(a1) * R, Math.sin(a1) * R);
    shape.lineTo(Math.cos(a2) * r, Math.sin(a2) * r);
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.28, bevelEnabled: true, bevelSize: 0.04, bevelThickness: 0.04, bevelSegments: 2 });
  const mat = new THREE.MeshStandardMaterial({ color: PROP_COLORS.star, metalness: 0.7, roughness: 0.3, envMapIntensity: 0.8 });
  const star1 = new THREE.Mesh(geo, mat);
  const star2 = new THREE.Mesh(geo, mat);
  star2.rotation.y = Math.PI / 2;
  g.add(star1, star2);
  g.rotation.z = Math.random() * Math.PI;
  return g;
}

// 雪花：六角星（三组长条加粗实心），白色
function makeSnowflake() {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: PROP_COLORS.snowflake, metalness: 0.1, roughness: 0.5, envMapIntensity: 0.6 });
  for (let k = 0; k < 3; k++) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.16, 0.12), mat);
    bar.rotation.z = (k * Math.PI) / 3;
    g.add(bar);
  }
  const center = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 10), mat);
  g.add(center);
  g.rotation.x = 0.3;
  return g;
}

// 按类型创建指定立体元素
function makeChristmasProp(type) {
  switch (type) {
    case 'gift': return makeGift();
    case 'hat': return makeHat();
    case 'candy': return makeCandy();
    case 'star': return makeStarProp();
    case 'snowflake': return makeSnowflake();
    default: return makeGift();
  }
}

// 拍立得照片卡：散落浮现后挂到树枝上（仅 8 张真实照片）
function makePhotoCards() {
  const group = new THREE.Group();
  // 横图拍立得：宽 1.5 高 1（约 3:2）
  const geo = new THREE.PlaneGeometry(1.5, 1);
  // 挂树高度分层（8 张真实照片的挂点高度参数 t）
  const tArr = [0.22, 0.42, 0.68, 0.3, 0.55, 0.78, 0.2, 0.5];
  // 照片在环绕轨道上的基准角度（弧度），刻意错开
  const angArr = [0.3, 1.05, 1.9, 2.75, 3.5, 4.35, 5.05, 5.85];
  for (let i = 0; i < PHOTO_COUNT; i++) {
    const mat = new THREE.MeshBasicMaterial({
      map: makePolaroidTexture(i),
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
    });
    const card = new THREE.Mesh(geo, mat);
    const ang = angArr[i % 8];
    const t = tArr[i % 8];
    card.userData = {
      isClone: false,
      src: i,
      hang: helixPoint(t, ang - t * TURNS * Math.PI * 2, -0.15),
      hangScale: 0.9 - t * 0.32,
      floatScale: 1.9,
      delay: (i % 4) * 0.05,
      baseOpacity: 1,
      focusScale: 11,
      spinSeed: Math.random() * Math.PI * 2,
    };
    card.visible = false;
    group.add(card);
  }
  return group;
}

// 挂树点缀用的立体圣诞元素（24 个，最终也挂树，比照片小一点）
function makeTreeProps() {
  const group = new THREE.Group();
  const types = ['gift', 'hat', 'candy', 'star', 'snowflake'];
  const PROP_COUNT = 24;
  // 元素体积比照片小一点（照片 1.5 宽，元素尺度约 0.9~1.2）
  const sizeMap = { gift: 1.0, hat: 0.95, candy: 0.85, star: 0.9, snowflake: 1.05 };
  for (let i = 0; i < PROP_COUNT; i++) {
    const type = types[i % types.length];
    const prop = makeChristmasProp(type);
    prop.scale.setScalar(sizeMap[type] * THREE.MathUtils.randFloat(0.85, 1.15));
    // 收集元素内部所有子 mesh 材质，统一设为可透明，供淡入/淡出用
    const mats = [];
    const baseOpacities = [];
    prop.traverse((o) => {
      if (o.isMesh && o.material) {
        const list = Array.isArray(o.material) ? o.material : [o.material];
        list.forEach((m) => {
          m.transparent = true;
          mats.push(m);
          baseOpacities.push(m.opacity != null ? m.opacity : 1);
        });
      }
    });
    prop.userData = {
      isProp: true,
      type,
      hang: null, // 挂树点（在统一分配时填）
      hangScale: 0.55, // 元素挂树后略缩小
      floatScale: prop.scale.x, // 散落浮现时保持原大小
      delay: (i % 4) * 0.04,
      baseOpacity: 1,
      spinSeed: Math.random() * Math.PI * 2,
      mats,
      baseOpacities,
    };
    prop.visible = false;
    group.add(prop);
  }
  return group;
}

export default function TreeScene({ theme: themeKey }) {
  const containerRef = useRef(null);
  const anim = useRef({});
  // 主场景已进入运行状态（点击页由 index.html 原生层承接，点 YES 后触发 begin 启动动画）
  const [started, setStarted] = useState(false);
  const [textOn, setTextOn] = useState(false);
  // 背景图是否已加载完成（加载完成前不显示开场画面，避免进入时黑屏）
  const [bgReady, setBgReady] = useState(false);

  useEffect(() => {
    const theme = THEMES[themeKey];
    const container = containerRef.current;
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, LIGHT ? 1.5 : 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 300);
    // 约 40° 俯角，看到完整爱心和大部分地面光环
    const dist = 27;
    const elev = THREE.MathUtils.degToRad(40);
    // 相机球坐标基准：azimuth 水平方位角，polar 俯仰角（从正上方往下）
    const cam = {
      azim: 0, // 水平旋转角
      polar: elev, // 俯仰角
      dist: dist,
      targetAzim: 0, // 松手后平稳回落的自动自转目标
      targetPolar: elev,
    };
    const lookAt = new THREE.Vector3(0, 6.5, 0);
    const applyCamera = () => {
      const d = cam.dist;
      camera.position.set(
        lookAt.x + d * Math.cos(cam.polar) * Math.sin(cam.azim),
        lookAt.y + d * Math.sin(cam.polar),
        lookAt.z + d * Math.cos(cam.polar) * Math.cos(cam.azim)
      );
      camera.lookAt(lookAt);
      camera.updateMatrixWorld();
    };
    applyCamera();

    // 樱粉夜（默认主题）使用图片背景，其余主题用纯色渐变
    let bgImageTex = null;       // 默认横屏背景图
    let bgMobileTex = null;      // 手机竖屏背景图
    let bgImageOpacity = 0;
    let bgTexAspect = 1;         // 横屏图宽高比
    let bgMobileTexAspect = 1;   // 竖屏图宽高比
    if (themeKey === 'sakura') {
      // 背景图加载计数：横/竖两张都就绪后才认为背景 ready
      let loaded = 0;
      const markLoaded = () => {
        loaded++;
        if (loaded >= 2) setBgReady(true);
      };
      // 横屏背景图
      const imgUrl = new URL('../assets/bg-sakura.webp', import.meta.url).href;
      const img = new Image();
      img.src = imgUrl;
      img.onload = () => {
        bgImageTex = new THREE.Texture(img);
        bgImageTex.colorSpace = THREE.SRGBColorSpace;
        bgImageTex.needsUpdate = true;
        bgTexAspect = img.naturalWidth / img.naturalHeight;
        markLoaded();
        // 纹理就绪后，交给 resize() 按当前窗口方向应用
        if (typeof resize === 'function') resize();
      };
      // 手机竖屏背景图
      const mobUrl = new URL('../assets/bg-mobile.webp', import.meta.url).href;
      const mobImg = new Image();
      mobImg.src = mobUrl;
      mobImg.onload = () => {
        bgMobileTex = new THREE.Texture(mobImg);
        bgMobileTex.colorSpace = THREE.SRGBColorSpace;
        bgMobileTex.needsUpdate = true;
        bgMobileTexAspect = mobImg.naturalWidth / mobImg.naturalHeight;
        markLoaded();
        // 纹理就绪后，交给 resize() 按当前窗口方向应用
        if (typeof resize === 'function') resize();
      };
      // 兜底：万一某张图加载失败（onerror 不触发 onload），超时也放行，避免永远黑屏
      setTimeout(() => setBgReady(true), 3000);
    } else {
      // 非图片背景主题，无需等待
      setBgReady(true);
    }

    // 站酷快乐体字体就绪后，重新绘制所有拍立得文案（避免首次渲染字体未加载）
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        for (const redraw of _polaroidRedraws) redraw();
      });
      // 字体其实已就绪时,上面的 ready 会立即 resolve；额外再主动试探一次「ZCOOL KuaiLe」
      document.fonts.load("75px 'ZCOOL KuaiLe'").then(() => {
        for (const redraw of _polaroidRedraws) redraw();
      });
    }
    // 背景图异步加载前，用柔和粉紫兜底，避免进入时黑屏（图片就绪后被 cover 覆盖）
    const bgFallback = new THREE.Color(theme.glow).lerp(new THREE.Color('#2a1a28'), 0.55);
    scene.background = bgFallback;

    const bg = makeBackground(theme, null, 0, 1);
    camera.add(bg);
    scene.add(camera);

    const glowTex = makeGlowTexture();
    scene.add(makeStars(glowTex));
    const sparkles = makeSparkles(glowTex, theme.ribbonA);
    scene.add(sparkles);
    // 环绕星尘带（方案B）：金粉 + 樱花粉光点环绕树周围，缓慢旋转
    const orbitDust = makeOrbitDust(glowTex, '#FFD27A', theme.ribbonA, 160);
    scene.add(orbitDust);

    const tree = new THREE.Group();
    const lineA = makeRibbonLine(theme.ribbonA, 0, 0.38);
    const lineB = makeRibbonLine(theme.ribbonB, Math.PI, 0.3);
    const ribbonA = makeRibbon(glowTex, theme.ribbonA, 0, LIGHT ? 2200 : 4000, 0.27, 1);
    const ribbonB = makeRibbon(glowTex, theme.ribbonB, Math.PI, LIGHT ? 2200 : 4000, 0.21, 0.9);
    const fill = makeFill(glowTex, theme.fill, LIGHT ? 1400 : 4200);
    tree.add(lineA, lineB, ribbonA, ribbonB, fill);
    const heart = makeHeart(glowTex, theme.heart);
    const heartGlow = makeGlowSprite(glowTex, theme.heart, 3.8, 0.55);
    heartGlow.position.y = HEART_Y;
    tree.add(heart, heartGlow);
    const ornaments = makeOrnaments(theme);
    tree.add(ornaments);
    const baseGlow = makeGlowSprite(glowTex, theme.glow, 14, 0.28);
    baseGlow.position.y = 0.6;
    tree.add(baseGlow);
    const rings = makeRings(theme);
    tree.add(rings);
    const cards = makePhotoCards();
    // 照片组挂到 scene 顶层（不进 tree），位置随树手动计算，朝向始终 lookAt 相机，避免随树旋转而翻面
    scene.add(cards);
    const props = makeTreeProps();
    tree.add(props);
    scene.add(tree);

    // 放大查看器：独立的横图照片，scene 下，用于点照片放大展示（不移动树上照片的层级）
    const viewer = new THREE.Mesh(
      new THREE.PlaneGeometry(1.5, 1),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, side: THREE.DoubleSide })
    );
    viewer.visible = false;
    viewer.renderOrder = 999; // 置于最上层
    scene.add(viewer);

    // 金光瀑布粒子：自动周期触发，金光滑着树形从上往下流到树根
    const GOLD_N = 800;
    const goldGeo = new THREE.BufferGeometry();
    const goldPos = new Float32Array(GOLD_N * 3);
    // goldVel 复用：存 [t 高度参数(0=根,1=顶), 方位角ang, 下滑速度]
    const goldVel = new Float32Array(GOLD_N * 3);
    const goldLife = new Float32Array(GOLD_N); // 剩余寿命（秒）
    const goldAge = new Float32Array(GOLD_N);
    for (let i = 0; i < GOLD_N; i++) { goldPos[i * 3 + 1] = -999; goldLife[i] = 0; }
    goldGeo.setAttribute('position', new THREE.BufferAttribute(goldPos, 3));
    const goldMat = new THREE.PointsMaterial({
      color: '#FFD27A',
      size: 0.2,
      map: glowTex,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const gold = new THREE.Points(goldGeo, goldMat);
    gold.frustumCulled = false;
    scene.add(gold);
    const goldState = { pos: goldPos, t: goldVel, life: goldLife, age: goldAge, cursor: 0, active: 0 };

    // 开场用的飞行星星和它的光尾
    const star = makeGlowSprite(glowTex, '#FFFFFF', 1.6, 1);
    star.visible = false;
    scene.add(star);
    const trailN = 60;
    const trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(trailN * 3), 3));
    const trailColors = new Float32Array(trailN * 3);
    trailGeo.setAttribute('color', new THREE.BufferAttribute(trailColors, 3));
    const trail = new THREE.Points(
      trailGeo,
      new THREE.PointsMaterial({
        size: 0.4,
        map: glowTex,
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    trail.visible = false;
    trail.frustumCulled = false;
    scene.add(trail);

    scene.add(new THREE.AmbientLight('#FFFFFF', 0.5));
    // 给金属彩球提供反光环境，否则彩球会是黑色的
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    const key = new THREE.DirectionalLight(theme.keyLight, 1.4);
    key.position.set(-8, 16, 10);
    scene.add(key);
    const fillLight = new THREE.DirectionalLight(theme.fillLight, 0.6);
    fillLight.position.set(6, 4, -6);
    scene.add(fillLight);

    const composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), 0.85, 0.7, 0.9));

    const a = (anim.current = { started: false, t0: 0, textShown: false, bgShown: false, camDist: dist, appliedDist: dist, done: false, doneAt: 0, ready: false, readyAt: 0, azim: 0, targetAzim: 0, polar: elev, targetPolar: elev, dragging: false, lastX: 0, lastY: 0, focused: null, gold: goldState, goldHolding: false, userZoom: 1, panX: 0, panY: 0, pinchDist: 0, pinchZoom: 1, pinchMoved: false, pinchActive: false, tapStartX: 0, tapStartY: 0, justFocused: false, gestured: false });
    const clock = new THREE.Clock();
    a.begin = () => {
      if (a.started) return;
      a.started = true;
      a.t0 = clock.getElapsedTime();
      tree.visible = true;
      star.visible = true;
      trail.visible = true;
      // 点击进入时才显示背景图（此时背景图已预加载完，立即显示无跳变）
      a.bgShown = true;
      if (typeof resize === 'function') resize();
    };

    const resize = () => {
      const w = container.clientWidth || 1;
      const h = container.clientHeight || 1;
      renderer.setSize(w, h, false);
      composer.setSize(w, h);
      camera.aspect = w / h;
      // 竖屏时适当拉远 + 整体等比缩小树与照片，保证横向环绕都收进窄画面；系数越小树越大
      const isPortrait = camera.aspect < 1;
      // PC（横屏）用 0.85 拉近，让树更大；竖屏用竖屏公式
      const fit = isPortrait ? (1 / camera.aspect) * 0.55 : 0.85;
      cam.dist = a.camDist * Math.min(fit, 1.45);
      // 竖屏整体缩小：树 + 元素等比缩小（照片位置/尺寸在下文艺符缩放）
      const ts = isPortrait ? 0.88 : 1;
      tree.scale.setScalar(ts);
      applyCamera();
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      const planeH = 2 * 100 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      bg.scale.set(planeH * camera.aspect * 1.1, planeH * 1.1, 1);
      bg.position.set(0, 0, -100);
      // 更新背景图片的 cover 裁切比例（平面实际宽高比 = camera.aspect）
      if (bg.userData.bgMat) {
        bg.userData.bgMat.uniforms.uPlaneAspect.value = camera.aspect;
        // 根据横竖屏切换背景图：竖屏用手机专用竖图，横屏用默认横图
        const wantMobile = isPortrait && bgMobileTex;
        const curTex = bg.userData.bgMat.uniforms.uImage.value;
        if (wantMobile && curTex !== bgMobileTex) {
          bg.userData.bgMat.uniforms.uImage.value = bgMobileTex;
          bg.userData.bgMat.uniforms.uTexAspect.value = bgMobileTexAspect;
          // 竖图：顶部对齐 + 等比不变形 + 底部单侧裁切
          bg.userData.bgMat.uniforms.uAlignTop.value = 1;
          // 顶部对齐的纹理映射：coverH = 屏幕AR/图AR = 图显示高度占屏幕比例
          const coverH = camera.aspect / bgMobileTexAspect;
          if (coverH <= 1.0) {
            // 图比屏幕高瘦：宽度撑满、高度超出，底部裁切
            bgMobileTex.repeat.set(1, 1 / coverH);
            bgMobileTex.offset.set(0, 1 - coverH);
          } else {
            // 图比屏幕矮：宽度撑满后高度不足，底部露缝（渐变兜底），顶部对齐
            bgMobileTex.repeat.set(1, 1);
            bgMobileTex.offset.set(0, 0);
          }
        } else if (!wantMobile && bgImageTex && curTex !== bgImageTex) {
          bg.userData.bgMat.uniforms.uImage.value = bgImageTex;
          bg.userData.bgMat.uniforms.uTexAspect.value = bgTexAspect;
          // 横图：居中 cover（不变）
          bg.userData.bgMat.uniforms.uAlignTop.value = 0;
        }
        // 背景图透明度：点击前不显示（0），点击进入后才显示（横0.25/竖0.45，图偏亮故调淡避免抢树风头）
        if (a.bgShown) {
          bg.userData.bgMat.uniforms.uOpacity.value = wantMobile ? 0.45 : 0.25;
        } else {
          bg.userData.bgMat.uniforms.uOpacity.value = 0;
        }
      }
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    // 开场前：树、光环、爱心、照片、元素全部隐藏
    tree.visible = false;
    const resetReveal = () => {
      [ribbonA, ribbonB, fill].forEach((p) => p.geometry.setDrawRange(0, 0));
      [lineA, lineB].forEach((l) => l.geometry.setDrawRange(0, 0));
      ornaments.count = 0;
      heart.scale.set(0, 0, 0);
      heartGlow.material.opacity = 0;
      rings.scale.set(0.001, 0.001, 0.001);
      cards.children.forEach((c) => (c.visible = false));
      props.children.forEach((p) => (p.visible = false));
    };
    resetReveal();

    // === 照片 + 元素作为一个整体，错开均匀分布（角度穿插 + 高度错层，不重叠拥挤） ===
    // 树从上到下三等分：上(0.62~0.9)、中(0.34~0.62)、下(0.08~0.34)
    // 24 个元素分三组，每组 8 个均匀分布在一段高度内，绝对覆盖整棵树
    const PROP_COUNT = props.children.length; // 24
    const photoItems = [...cards.children];
    const TOTAL_SLOTS = photoItems.length + PROP_COUNT; // 32

    // 高度映射：把 0~1 的归一化位置映射到三段，保证不挤顶部
    // 用三段线性：pos 0→1 → t 0.08→0.9，且均匀覆盖（直接线性即可覆盖整树）
    const posToT = (pos) => 0.08 + pos * 0.82; // 0.08 ~ 0.90，线性均匀覆盖全树

    // 分配元素（固定装饰）：24 个元素按顺序从小到大高度，均分角度
    props.children.forEach((p, i) => {
      const u = p.userData;
      // 元素高度：等分（i 0~23），映射到 0.08~0.90，均匀覆盖整棵树
      const tNorm = posToT(i / (PROP_COUNT - 1));
      // 角度：均分 360°，每层错开
      const hangAng = (i / PROP_COUNT) * Math.PI * 2 + (i % 3) * 0.35;
      u.hang = helixPoint(tNorm, hangAng, -0.32);
      u.hangScale = 0.55;
      u.propT = tNorm;
      p.position.copy(u.hang);
      p.scale.setScalar(u.hangScale);
    });

    // 分配照片（散落浮现 → 挂树）
    photoItems.forEach((c, i) => {
      const u = c.userData;
      // 照片高度：等分 0.15~0.75（偏中下），与元素错开
      const tNorm = 0.15 + (i / (photoItems.length - 1)) * 0.6;
      const hangAng = (i / photoItems.length) * Math.PI * 2 + THREE.MathUtils.randFloat(-0.15, 0.15);
      u.hang = helixPoint(tNorm, hangAng, -0.15);
      u.hangScale = 1.05 - tNorm * 0.3; // 挂树后加大约 20%（0.75~1.02）
      // 散落浮现起始位置：黄金角 + 半径分层 + 高度错层，确定性均匀分布（不重叠、不聚簇）
      const GOLDEN = Math.PI * (3 - Math.sqrt(5)); // 黄金角 ≈ 137.5°，斐波那契螺旋自然铺满圆周
      const scatterAng = i * GOLDEN;
      // 半径三层固定轮换（6.2 / 7.0 / 7.8），同层黄金角已保证彼此远离
      const scatterRadius = 6.2 + (i % 3) * 0.8;
      // 高度按黄金角派生，均匀覆盖中下部高度区间，避免同层同高
      const scatterY = 1.4 + (i * GOLDEN % 1) * (TREE_HEIGHT * 0.5);
      u.scatterPos = new THREE.Vector3(
        Math.cos(scatterAng) * scatterRadius,
        scatterY,
        Math.sin(scatterAng) * scatterRadius
      );
      c.position.copy(u.scatterPos);
    });

    const base = sparkles.geometry.attributes.position.array.slice();
    const starStart = new THREE.Vector3(0, 21, -5);
    const starCtrl = new THREE.Vector3(0, 13, 1.5);
    const starEnd = new THREE.Vector3(0, 0.3, 0);
    const heartPos = new THREE.Vector3(0, HEART_Y, 0);
    const topPoint = helixPoint(1, 0, 0.2);
    const tmp = new THREE.Vector3();
    const revealAll = [ribbonA, ribbonB, fill];
    // 保存树的粒子原始位置，用于绽放时沿径向向外扩散再收回
    const bloomBases = revealAll.map((p) => p.geometry.attributes.position.array.slice());
    // 也保存彩球的原始矩阵，用于绽放轻微外扩
    const ornamentsBase = ornaments.instanceMatrix.array.slice();

    // 照片拾取：点击/触摸照片放大，再点收回
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const ndc = (clientX, clientY) => {
      const r = container.getBoundingClientRect();
      pointer.x = ((clientX - r.left) / r.width) * 2 - 1;
      pointer.y = -((clientY - r.top) / r.height) * 2 + 1;
    };
    const pickCard = (clientX, clientY) => {
      if (!a.done) return;
      ndc(clientX, clientY);
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(cards.children, false);
      // 只拾取真实照片（复制照片已淡出，不参与点击放大）
      const hit = hits.find((h) => !h.object.userData.isClone);
      return hit ? hit.object : null;
    };
    const focusCard = (card) => {
      a.focused = card;
      if (card) {
        // 把照片纹理搬到 viewer 展示
        viewer.material.map = card.material.map;
        viewer.material.color.set('#FFFFFF');
        viewer.material.opacity = 0;
        viewer.visible = true;
        // 重置手动缩放与平移
        a.userZoom = 1;
        a.panX = 0;
        a.panY = 0;
        a.pinchDist = 0;
        a.pinchZoom = 1;
        a.pinchMoved = false;
        a.pinchActive = false;
        a.justFocused = true; // 标记刚进入放大态，忽略本次触摸序列的「轻点收回」
        a.gestured = false;
        // 初始位置 = 照片世界位置
        card.getWorldPosition(viewer.position);
        viewer.quaternion.copy(camera.quaternion);
        viewer.scale.set(card.scale.x, card.scale.y, 1);
      } else {
        viewer.visible = false;
        a.pinchMoved = false;
        a.justFocused = false;
      }
    };

    // 手势：点照片放大 / 拖动旋转（鼠标 + 触摸统一）
    const onPointerDown = (e) => {
      if (!a.done) return;
      // 多指触摸（>=2）交给 touch 事件处理缩放手势，pointer 不重复处理
      if (e.pointerType === 'touch' && (e.touches?.length ?? 0) >= 2) return;
      // 已经在放大查看
      if (a.focused) {
        // 鼠标：点一下直接收回（PC 不做平移缩放）
        if (e.pointerType !== 'touch') {
          focusCard(null);
        }
        // 触摸单指：交给 touchmove/touchend 处理平移与轻点收回
        a.dragging = false;
        a.lastX = e.clientX;
        a.lastY = e.clientY;
        return;
      }
      // 点中照片 → 放大
      const card = pickCard(e.clientX, e.clientY);
      if (card) {
        focusCard(card);
        return;
      }
      // 点空白处 → 拖动旋转
      a.dragging = true;
      a.lastX = e.clientX;
      a.lastY = e.clientY;
      container.setPointerCapture(e.pointerId);
    };
    const onPointerMove = (e) => {
      // 触摸单指平移由 touchmove 处理；这里只处理拖动旋转树
      if (a.dragging) {
        const dx = e.clientX - a.lastX;
        const dy = e.clientY - a.lastY;
        a.lastX = e.clientX;
        a.lastY = e.clientY;
        a.azim += dx * 0.005;
        a.polar += dy * 0.005;
        a.polar = THREE.MathUtils.clamp(a.polar, 0.05, 1.5);
      }
    };
    const endDrag = (e) => {
      if (a.dragging) {
        a.dragging = false;
        try { container.releasePointerCapture(e.pointerId); } catch (_) {}
      }
    };
    container.addEventListener('pointerdown', onPointerDown);
    container.addEventListener('pointermove', onPointerMove);
    container.addEventListener('pointerup', endDrag);
    container.addEventListener('pointercancel', endDrag);
    // 触摸手势：阻止默认 + 放大态下双指缩放 / 单指平移
    const touchDist = (touches) => {
      if (touches.length < 2) return 0;
      const dx = touches[0].clientX - touches[1].clientX;
      const dy = touches[0].clientY - touches[1].clientY;
      return Math.hypot(dx, dy);
    };
    container.addEventListener('touchstart', (e) => {
      if (!a.done) return;
      if (!a.focused) return;
      if (e.touches.length >= 2) {
        // 双指开始：记录初始距离与当前缩放
        a.pinchDist = touchDist(e.touches);
        a.pinchZoom = a.userZoom;
        a.pinchActive = true;
      } else if (e.touches.length === 1) {
        // 单指开始：记录按下位置，用于判断是否是「轻点收回」
        a.tapStartX = e.touches[0].clientX;
        a.tapStartY = e.touches[0].clientY;
        a.lastX = e.touches[0].clientX;
        a.lastY = e.touches[0].clientY;
        a.pinchMoved = false;
      }
    }, { passive: true });
    container.addEventListener('touchmove', (e) => {
      if (a.done) e.preventDefault();
      if (!a.focused) return;
      if (e.touches.length >= 2) {
        // 双指缩放：按距离比例缩放，范围 1.0 ~ 1.5
        const d = touchDist(e.touches);
        if (a.pinchDist > 0) {
          const ratio = d / a.pinchDist;
          a.userZoom = THREE.MathUtils.clamp(a.pinchZoom * ratio, 1.0, 1.5);
          a.pinchMoved = true;
          a.gestured = true;
        }
      } else if (e.touches.length === 1) {
        // 单指平移（放大态）
        const t = e.touches[0];
        const dx = t.clientX - a.lastX;
        const dy = t.clientY - a.lastY;
        if (Math.abs(dx) + Math.abs(dy) > 3) { a.pinchMoved = true; a.gestured = true; }
        a.panX += dx;
        a.panY += dy;
        a.lastX = t.clientX;
        a.lastY = t.clientY;
      }
    }, { passive: false });
    container.addEventListener('touchend', (e) => {
      if (!a.focused) return;
      // 进入放大态的那次点击：忽略收回（防止「点照片放大」被这同一个触摸序列立即收回）
      if (a.justFocused) {
        a.justFocused = false;
        return;
      }
      if (e.touches.length < 2) {
        a.pinchDist = 0;
        a.pinchActive = false;
      }
      // 全部手指抬起：若本序列没有明显移动（轻点）→ 收回
      if (e.touches.length === 0 && !a.pinchMoved) {
        focusCard(null);
      }
    }, { passive: true });

    let raf = 0;

    const animate = () => {
      raf = requestAnimationFrame(animate);
      const t = clock.getElapsedTime();
      const dt = Math.min(0.05, t - (a._lastT || t)); // 帧间隔（秒），限制上限防止跳帧
      a._lastT = t;

      // 临时变量：照片已移到世界空间，用于把树局部挂点转为世界坐标、以及每帧朝向相机
      const _treeQuat = new THREE.Quaternion();
      tree.getWorldQuaternion(_treeQuat);
      const _hangWorld = new THREE.Vector3();
      const _treeScale = tree.scale.x; // 树的当前等比缩放（竖屏整体缩小用），供照片位置与尺寸同步

      // 背景里缓缓飘动的闪粉
      const arr = sparkles.geometry.attributes.position.array;
      for (let i = 0; i < arr.length / 3; i++) {
        arr[i * 3] = base[i * 3] + Math.sin(t * 0.4 + i) * 0.25;
        arr[i * 3 + 1] = base[i * 3 + 1] + Math.sin(t * 0.3 + i * 1.7) * 0.35;
      }
      sparkles.geometry.attributes.position.needsUpdate = true;

      // 环绕星尘带：缓缓绕树旋转 + 整体轻微闪烁
      orbitDust.rotation.y = t * 0.06;
      orbitDust.material.opacity = 0.5 + Math.sin(t * 0.7) * 0.18;

      // 开场动画：每个画面都根据“从点击起经过的时间 e”直接计算状态，
      // 即使设备帧率低、跳过了某些帧，也不会漏掉任何阶段。
      if (a.started) {
        const e = a.freeze != null ? a.freeze : t - a.t0;
        const flyP = Math.pow(clamp01(e / T_FLY), 2);
        const ringQ = clamp01((e - T_FLY) / (T_RING - T_FLY));
        const b = clamp01((e - T_RING) / (T_BUILD - T_RING));
        const h = clamp01((e - T_BUILD) / (T_HEART - T_BUILD));
        const f = clamp01((e - T_HEART) / (T_PHOTOS - T_HEART));
        const fs = clamp01((e - T_SCATTER) / (T_PHOTOS - T_SCATTER)); // 散落浮现进度（提前开始）

        // 1. 星星从上方飞落到地面中央
        if (e < T_FLY) {
          const q = 1 - flyP;
          tmp.set(0, 0, 0)
            .addScaledVector(starStart, q * q)
            .addScaledVector(starCtrl, 2 * q * flyP)
            .addScaledVector(starEnd, flyP * flyP);
          star.position.copy(tmp);
        }
        // 2. 贴着地面绕一圈，画出光环
        else if (e < T_RING) {
          const ang = ringQ * Math.PI * 2 + Math.PI / 2;
          star.position.set(Math.cos(ang) * 6.2, 0.3, Math.sin(ang) * 6.2);
        }
        // 3. 沿螺旋线从下往上生成树
        else if (e < T_BUILD) {
          star.position.copy(helixPoint(b, 0, 0.2));
        }
        // 4. 星星落到树顶，变成爱心
        else if (e < T_HEART) {
          star.position.lerpVectors(topPoint, heartPos, easeOut(h));
          star.material.opacity = 1 - h;
        }
        star.visible = e < T_HEART;
        trail.visible = e < T_HEART;

        // 5. 树、光环、彩球、爱心按进度显示
        const ringS = Math.max(0.001, easeOut(ringQ));
        rings.scale.set(ringS, ringS, ringS);
        baseGlow.material.opacity = 0.2 * ringQ;
        revealAll.forEach((pt) => pt.geometry.setDrawRange(0, Math.floor(pt.userData.total * b)));
        [lineA, lineB].forEach((l) => l.geometry.setDrawRange(0, Math.floor(901 * b)));
        ornaments.count = Math.floor(b * ornaments.instanceMatrix.count);
        // 圣诞元素作为树上固定装饰：随树从下到上建造而依次显现（进度 b 超过元素高度参数时出现）
        props.children.forEach((p) => {
          const pt = p.userData.propT;
          const revealQ = clamp01((b - pt * 0.85) / 0.3); // 树建到该高度附近时淡入
          p.visible = revealQ > 0;
          if (p.userData.mats) {
            for (let k = 0; k < p.userData.mats.length; k++) {
              p.userData.mats[k].opacity = (p.userData.baseOpacities[k] || 1) * revealQ;
            }
          }
        });
        a.camDist = dist * (1.25 - 0.25 * easeOut(b));
        if (h < 1) {
          const s = easeOut(h);
          heart.scale.set(s, s, 1);
          heartGlow.material.opacity = 0.55 * s;
        }
        if (h >= 1) { if (!a.done) a.doneAt = t; a.done = true; }

        // 6. 照片在树四周散落浮现，短暂停留后飘向挂点挂树（元素已作为固定装饰在阶段5显现）
        photoItems.forEach((item) => {
          const u = item.userData;
          // 散落浮现：从 T_SCATTER 起提前开始（约1.8s淡入+弹入，飘在树外围）
          const fsi = clamp01((fs - u.delay) / 0.9);
          const fadeIn = easeOut(clamp01(fsi / 0.35));  // 0~1 缓入淡入
          // 挂树进度：仍从 T_HEART(5.9s) 起（树完全长完后才飘向挂点）
          const fi = clamp01((f - u.delay) / 0.9);
          const hangP = easeOut(clamp01((fi - 0.35) / 0.65)); // 0~1 挂树进度

          // 用透明度渐显替代瞬间切换，避免「闪现」
          item.visible = fadeIn > 0.001;
          item.material.opacity = fadeIn;

          // 进场：从 0.35 倍弹入到散落大小（配合淡入，柔和进场）
          const popIn = 0.35 + 0.65 * easeOut(clamp01(fsi / 0.25));
          const floatSize = u.floatScale * popIn;

          // 散落位置（缓慢上浮一点点，更灵动）；竖屏整体缩小时同步缩小横向半径
          const floatY = Math.sin(t * 0.6 + u.spinSeed) * 0.3;
          const _ts2 = _treeScale || 1;
          const scatter = new THREE.Vector3(
            u.scatterPos.x * _ts2,
            u.scatterPos.y + floatY,
            u.scatterPos.z * _ts2
          );
          // 挂点是树局部坐标；用树的完整矩阵（含缩放+旋转）转为世界坐标后插值
          _hangWorld.copy(u.hang).applyMatrix4(tree.matrixWorld);
          item.position.lerpVectors(scatter, _hangWorld, hangP);

          // 从散落大小（含弹入过渡）缩放到挂树大小（叠加树的整体缩放）
          const s = THREE.MathUtils.lerp(floatSize, u.hangScale, hangP);
          item.scale.set(s * _ts2, s * _ts2, 1);
        });

        // 7. 底部祝福文字：树长成（5.2s）即显示；完全就绪标记仍等照片挂完（11s）
        if (e >= T_BUILD && !a.textShown) {
          a.textShown = true;
          setTextOn(true);
        }
        if (e >= T_PHOTOS && !a.ready) {
          a.readyAt = t;
          a.ready = true;
        }

        // 光尾：记录星星最近经过的位置，越早的越暗
        if (star.visible) {
          const tp = trailGeo.attributes.position.array;
          if (tp[3] === 0 && tp[4] === 0 && tp[5] === 0) {
            for (let i = 0; i < trailN; i++) {
              tp[i * 3] = star.position.x;
              tp[i * 3 + 1] = star.position.y;
              tp[i * 3 + 2] = star.position.z;
            }
          } else {
            for (let i = trailN - 1; i > 0; i--) {
              tp[i * 3] = tp[(i - 1) * 3];
              tp[i * 3 + 1] = tp[(i - 1) * 3 + 1];
              tp[i * 3 + 2] = tp[(i - 1) * 3 + 2];
            }
            tp[0] = star.position.x;
            tp[1] = star.position.y;
            tp[2] = star.position.z;
          }
          for (let i = 0; i < trailN; i++) {
            const k = Math.pow(1 - i / trailN, 2);
            trailColors[i * 3] = k;
            trailColors[i * 3 + 1] = k * 0.85;
            trailColors[i * 3 + 2] = k * 0.92;
          }
          trailGeo.attributes.position.needsUpdate = true;
          trailGeo.attributes.color.needsUpdate = true;
        }
      }

      if (a.appliedDist !== a.camDist) {
        a.appliedDist = a.camDist;
        resize();
      }

      if (a.done) {
        // 爱心呼吸
        const pulse = 1 + Math.sin(t * 2.2) * 0.05;
        heart.scale.set(pulse, pulse, 1);
        heartGlow.material.opacity = 0.45 + Math.sin(t * 2.2) * 0.12;

        // 自动缓慢自转；拖动时跟随指针，松手后平稳回落
        if (!a.dragging) {
          a.azim += 0.0016; // 很慢的自转
          a.targetAzim = a.azim;
        } else {
          a.targetAzim = a.azim;
        }
        // 俯仰角平滑回到默认值（松手后）
        a.polar += (a.targetPolar - a.polar) * 0.08;
        if (Math.abs(a.targetPolar - a.polar) < 0.0005) a.polar = a.targetPolar;

        // 拖动/自转都作用在整棵树上（照片随树一起转）
        tree.rotation.y = a.azim;
        // 相机俯仰应用
        cam.polar = a.polar;
        applyCamera();

        // === 自动循环特效：绽放 + 金光瀑布（照片挂完后自动播放，无需互动） ===
        const p = a.ready ? t - a.readyAt : -1; // 完全就绪后的时间
        const CYCLE = 6; // 一个循环周期（秒）
        const pc = p >= 0 ? p % CYCLE : -1; // 循环内相位

        // 绽放：相位 2.0~3.5s，粒子径向膨胀再收回（单次 1.5s，更利落）
        let bloomK = 0;
        if (pc >= 2.0 && pc < 3.5) {
          const bt = (pc - 2.0) / 1.5; // 0~1
          // 先膨胀到 +0.5，再收回：用 sin 包络，峰值在中间，两边为 0
          bloomK = Math.sin(bt * Math.PI) * 0.30;
        }
        // 应用绽放：树粒子沿水平径向向外扩散，彩球外扩，光环增强
        revealAll.forEach((p, idx) => {
          const arr = p.geometry.attributes.position.array;
          const b = bloomBases[idx];
          for (let i = 0; i < arr.length; i += 3) {
            arr[i] = b[i] * (1 + bloomK);       // x 放大
            arr[i + 1] = b[i + 1];              // y 不变
            arr[i + 2] = b[i + 2] * (1 + bloomK); // z 放大
          }
          p.geometry.attributes.position.needsUpdate = true;
        });
        // 彩球径向外扩（InstancedMesh 矩阵的平移部分按 bloomK 缩放，回落时恢复原位）
        {
          const im = ornaments.instanceMatrix.array;
          let changed = false;
          for (let i = 0; i < im.length; i += 16) {
            const nx = ornamentsBase[i + 12] * (1 + bloomK * 0.4);
            const nz = ornamentsBase[i + 14] * (1 + bloomK * 0.4);
            if (im[i + 12] !== nx || im[i + 14] !== nz) changed = true;
            im[i + 12] = nx;
            im[i + 14] = nz;
          }
          if (changed) ornaments.instanceMatrix.needsUpdate = true;
        }
        baseGlow.material.opacity = 0.2 + 0.35 * (bloomK / 0.45);

        // 金光瀑布：照片挂完后持续流动，无时间间隔
        a.goldHolding = true;
      }

      // 金光瀑布粒子：金色小颗粒从树上匀速脱落、自由下落飘散，一路落到树根
      const gd = a.gold;
      const goldActive = a.goldHolding || gd.active > 0;
      if (goldActive) {
        // 发射新粒子：从树的各高度表面随机脱落
        const emit = a.goldHolding ? 12 : 0;
        for (let k = 0; k < emit; k++) {
          const idx = gd.cursor % GOLD_N;
          gd.cursor++;
          const t0 = 0.2 + Math.random() * 0.8; // 树的上中下都有金光脱落
          const ang = Math.random() * Math.PI * 2;
          const r0 = TREE_RADIUS * Math.pow(1 - t0, 0.9) + 0.12;
          const bx = Math.cos(ang) * r0;
          const bz = Math.sin(ang) * r0;
          gd.t[idx * 3] = bx;              // 初始 x（摇摆中心）
          gd.t[idx * 3 + 1] = bz;          // 初始 z（摇摆中心）
          gd.t[idx * 3 + 2] = 1.8 + Math.random() * 1.6; // 匀速下落速度（单位/秒）
          gd.pos[idx * 3] = bx;
          gd.pos[idx * 3 + 1] = t0 * TREE_HEIGHT + 0.3;
          gd.pos[idx * 3 + 2] = bz;
          gd.age[idx] = 0;
          gd.life[idx] = 6.0 + Math.random() * 2.0;
        }
        // 更新所有存活粒子：匀速下落，横向轻微飘散摇摆
        let alive = 0;
        for (let i = 0; i < GOLD_N; i++) {
          if (gd.life[i] <= 0) { gd.pos[i * 3 + 1] = -999; continue; }
          const vy = gd.t[i * 3 + 2];
          gd.pos[i * 3 + 1] -= vy * dt; // 匀速下落
          gd.age[i] += dt;
          if (gd.pos[i * 3 + 1] < 0.1 || gd.age[i] >= gd.life[i]) {
            gd.life[i] = 0;
            gd.pos[i * 3 + 1] = -999;
            continue;
          }
          // 横向轻微摇摆（飘散感）
          const bx = gd.t[i * 3];
          const bz = gd.t[i * 3 + 1];
          gd.pos[i * 3] = bx + Math.sin(gd.age[i] * 2.2 + i) * 0.35;
          gd.pos[i * 3 + 2] = bz + Math.cos(gd.age[i] * 1.8 + i) * 0.35;
          alive++;
        }
        gd.active = alive;
        goldGeo.attributes.position.needsUpdate = true;
        goldMat.opacity = Math.min(1, 0.4 + gd.active * 0.0008);
      } else {
        goldMat.opacity *= 0.92;
        if (goldMat.opacity < 0.02) goldMat.opacity = 0;
      }

      // 照片朝向：照片已移到世界空间，每帧直接 lookAt 相机（+Z 指向相机，up 保持世界竖直），
      // 不随树旋转，彻底避免翻面
      const _wp = new THREE.Vector3();
      const _lookM = new THREE.Matrix4();
      tree.updateMatrixWorld();
      cards.children.forEach((c) => {
        // 挂树完成后，照片位置随树一起绕圈（挂点用树的完整矩阵变换，含缩放与旋转），尺寸同步树缩放
        if (a.ready) {
          c.position.copy(c.userData.hang).applyMatrix4(tree.matrixWorld);
          const hs = (c.userData.hangScale || 1) * _treeScale;
          c.scale.set(hs, hs, 1);
        }
        // 照片尺寸同步树的缩放（竖屏整体缩小），并叠加各自的挂树/放大 scale
        c.getWorldPosition(_wp);
        _lookM.lookAt(_wp, camera.position, camera.up);
        c.quaternion.setFromRotationMatrix(_lookM);
      });
      // viewer 直接在世界空间，正面朝向镜头（同样 lookAt 保证竖立）
      if (viewer.visible) {
        _lookM.lookAt(viewer.position, camera.position, camera.up);
        viewer.quaternion.setFromRotationMatrix(_lookM);
      }

      // 照片放大 / 收回过渡：仅在开场完成后生效（用独立 viewer 展示，树上照片只变暗）
      if (a.done) {
        // 树上照片：聚焦时变暗，未聚焦恢复
        cards.children.forEach((c) => {
          const targetOpacity = a.focused ? 0.18 : c.userData.baseOpacity;
          c.material.opacity += (targetOpacity - c.material.opacity) * 0.12;
        });

        // viewer：放大到相机前方 / 收回
        if (viewer.visible) {
          const dShow = 9;
          const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).multiplyScalar(dShow);
          const show = camera.position.clone().add(dir);
          // 动态计算放大目标：照片宽占展示位视野宽度比例
          // 横屏（PC）取 60%；竖屏（手机）取 90%（横图 3:2，高度约 60% 屏宽，看得清人脸）
          const ratio = camera.aspect < 1 ? 0.90 : 0.60;
          const halfW = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * dShow;
          const fullW = halfW * 2 * camera.aspect;
          const targetScale = (fullW * ratio) / 1.5;
          // 叠加手动双指缩放（1.0 ~ 1.5 倍）；手势时直接跟手、入场时平滑过渡
          let curZoom;
          let s;
          let target;
          const rect = container.getBoundingClientRect();
          const halfH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * dShow;
          const worldPerPx = (halfH * 2) / rect.height; // 垂直方向世界单位/像素
          const panWorld = new THREE.Vector3();
          const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
          const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
          panWorld.addScaledVector(right, a.panX * worldPerPx);
          panWorld.addScaledVector(up, -a.panY * worldPerPx);
          target = show.clone().add(panWorld);

          if (a.gestured) {
            // 手势中：缩放、尺寸、平移 100% 跟手（直接赋值，零滞后）
            curZoom = a.userZoom;
            s = targetScale * curZoom;
            viewer.position.copy(target);
          } else {
            // 入场：平滑过渡到目标
            curZoom = THREE.MathUtils.lerp(viewer.userData.zoom || 1, a.userZoom, 0.2);
            s = THREE.MathUtils.lerp(viewer.scale.x, targetScale * curZoom, 0.16);
            viewer.position.lerp(target, 0.16);
          }
          viewer.userData.zoom = curZoom;
          viewer.scale.set(s, s, 1);
          viewer.quaternion.copy(camera.quaternion);
          viewer.material.opacity = Math.min(1, viewer.material.opacity + 0.18);
        }
      }
      composer.render();
    };
    animate();

    // 调试用：地址带 ?auto=1 时跳过点击自动播放；再带 &t=秒数 时定格在该时刻
    const params = new URLSearchParams(window.location.search);
    const auto = params.get('auto') === '1';
    const freeze = parseFloat(params.get('t'));
    const focusIdx = parseInt(params.get('focus'), 10);
    if (auto && !Number.isNaN(freeze)) {
      a.freeze = freeze;
      a.begin();
      if (freeze >= T_BUILD) setTextOn(true);
      // ?focus=N 调试：定格后自动聚焦第 N 张照片，验证放大效果
      if (!Number.isNaN(focusIdx) && cards.children[focusIdx]) {
        focusCard(cards.children[focusIdx]);
      }
    }
    const autoTimer = auto && Number.isNaN(freeze) ? setTimeout(() => a.begin(), 400) : 0;

    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(autoTimer);
      ro.disconnect();
      scene.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) {
          if (o.material.map && o.material.map !== glowTex) o.material.map.dispose();
          o.material.dispose();
        }
      });
      glowTex.dispose();
      scene.environment.dispose();
      pmrem.dispose();
      composer.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [themeKey]);


  // 监听「原生 YES 按钮」派发的全局事件，触发主场景开场动画
  useEffect(() => {
    const onStart = () => {
      setStarted(true);
      anim.current.begin && anim.current.begin();
    };
    window.addEventListener('tree-start', onStart);
    return () => window.removeEventListener('tree-start', onStart);
  }, []);

  // 生成主场景淡雪（进入主场景后显示，盖在 3D 场景上方）
  useEffect(() => {
    if (!started) return;
    // 等 .main-snow 渲染到 DOM 后再填充
    const timer = setTimeout(() => {
      const el = document.querySelector('.main-snow');
      if (!el) return;
      let html = '';
      for (let i = 0; i < 70; i++) {
        const size = (Math.random() * 2.6 + 1.1).toFixed(2);
        const left = (Math.random() * 100).toFixed(2) + '%';
        const dur = (Math.random() * 7 + 7).toFixed(2) + 's';
        const delay = (-Math.random() * 14).toFixed(2) + 's';
        const dx = (Math.random() * 80 - 40).toFixed(0) + 'px';
        const opacity = (Math.random() * 0.35 + 0.3).toFixed(2);
        html += `<i style="left:${left};width:${size}px;height:${size}px;--dx:${dx};animation-duration:${dur};animation-delay:${delay};opacity:${opacity};"></i>`;
      }
      el.innerHTML = html;
    }, 50);
    return () => clearTimeout(timer);
  }, [started]);

  return (
    <>
      <div ref={containerRef} style={{ position: 'absolute', inset: 0 }} />
      {started && <div className="main-snow" />}
      {started && (
        <div className="music-deco" aria-hidden="true">
          <span className="music-box-dot" />
          <span className="music-notes">
            <i /><i /><i /><i />
          </span>
        </div>
      )}
    </>
  );
}
