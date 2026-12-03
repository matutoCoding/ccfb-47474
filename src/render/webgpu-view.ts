// WebGPU 三维视图：塘体/底质/岸坎 + 分层溶氧色场（r32float 纹理 + WGSL 色标/4 阈值等值线）
// + 增氧设备低模与转子动画 + 20 万气泡实例化 Billboard（存储缓冲，GPU 顶点阶段读取）
import type { DOEngine } from '../core/engine';
import { BUBBLE_COUNT, type BubbleSystem } from './bubbles';
import type { OrbitCamera } from './camera';
import type { Aerator, Pond } from '../core/types';
import { BOTTOM_INFO, shapeOutline, shapeTriangles } from '../core/geometry';
import { AERATOR_SPECS } from '../core/model';
import { doColor } from './colormap';
import { mat4Basis, mat4Identity, mat4Multiply, mat4RotateAxis, mat4RotateY, mat4Translate } from './math';

export interface ViewOptions {
  showDO: boolean;
  showBubbles: boolean;
  showDevices: boolean;
  /** 选中层：-1 = 全部层叠加；0..nl-1 仅该层高亮 */
  layer: number;
}

export interface ViewFrame {
  engine: DOEngine;
  bubbles: BubbleSystem;
  camera: OrbitCamera;
  options: ViewOptions;
  time: number;
}

export interface SimView {
  readonly kind: 'webgpu' | 'canvas2d';
  setScene(pond: Pond, aerators: Aerator[], engine: DOEngine): void;
  resize(): void;
  render(f: ViewFrame): void;
  dispose(): void;
}

const CAM_UBO_SIZE = 192; // viewProj(64)+view(64)+proj(64) + right/up(32) 实际 224，按 256 分配
const MODEL_UBO_SIZE = 80; // mat4(64)+vec4(16)

const WGSL_COMMON = /* wgsl */ `
struct Camera {
  viewProj: mat4x4<f32>,
  view: mat4x4<f32>,
  proj: mat4x4<f32>,
  right: vec4<f32>,
  up: vec4<f32>,
}
@group(0) @binding(0) var<uniform> cam: Camera;

fn doRamp(c: f32) -> vec3<f32> {
  let x = clamp(c, 0.0, 10.0);
  // 与 src/render/colormap.ts DO_RAMP 一致
  if (x < 1.5) { return mix(vec3<f32>(0.404,0.0,0.122), vec3<f32>(0.698,0.094,0.169), x/1.5); }
  if (x < 3.0) { return mix(vec3<f32>(0.698,0.094,0.169), vec3<f32>(0.937,0.396,0.286), (x-1.5)/1.5); }
  if (x < 4.0) { return mix(vec3<f32>(0.937,0.396,0.286), vec3<f32>(0.992,0.682,0.380), (x-3.0)); }
  if (x < 5.0) { return mix(vec3<f32>(0.992,0.682,0.380), vec3<f32>(0.996,0.878,0.545), (x-4.0)); }
  if (x < 6.0) { return mix(vec3<f32>(0.996,0.878,0.545), vec3<f32>(0.851,0.925,0.549), (x-5.0)); }
  if (x < 7.0) { return mix(vec3<f32>(0.851,0.925,0.549), vec3<f32>(0.569,0.749,0.859), (x-6.0)); }
  if (x < 8.0) { return mix(vec3<f32>(0.569,0.749,0.859), vec3<f32>(0.173,0.482,0.714), (x-7.0)); }
  return mix(vec3<f32>(0.173,0.482,0.714), vec3<f32>(0.031,0.188,0.420), clamp((x-8.0)/2.0,0.0,1.0));
}
`;

const MESH_SHADER = WGSL_COMMON + /* wgsl */ `
struct Model { model: mat4x4<f32>, color: vec4<f32>, }
@group(1) @binding(0) var<uniform> mdl: Model;
struct VIn {
  @location(0) pos: vec3<f32>,
  @location(1) nrm: vec3<f32>,
  @location(2) col: vec3<f32>,
}
struct VOut { @builtin(position) clip: vec4<f32>, @location(0) n: vec3<f32>, @location(1) col: vec3<f32>, }
@vertex fn vs(v: VIn) -> VOut {
  var o: VOut;
  let wp = mdl.model * vec4<f32>(v.pos, 1.0);
  o.clip = cam.viewProj * wp;
  o.n = normalize((mdl.model * vec4<f32>(v.nrm, 0.0)).xyz);
  o.col = v.col * mdl.color.rgb;
  return o;
}
@fragment fn fs(in: VOut) -> @location(0) vec4<f32> {
  let ld = normalize(vec3<f32>(0.35, 0.9, 0.25));
  let diff = max(dot(normalize(in.n), ld), 0.0);
  let shade = 0.42 + 0.58 * diff;
  return vec4<f32>(in.col * shade, 1.0);
}
`;

const COLOR_SHADER = WGSL_COMMON + /* wgsl */ `
struct Model { model: mat4x4<f32>, color: vec4<f32>, }
@group(1) @binding(0) var<uniform> mdl: Model;
struct VIn { @location(0) pos: vec3<f32>, @location(1) nrm: vec3<f32>, @location(2) col: vec3<f32>, }
struct VOut { @builtin(position) clip: vec4<f32>, @location(0) col: vec3<f32>, }
@vertex fn vs(v: VIn) -> VOut {
  var o: VOut;
  o.clip = cam.viewProj * mdl.model * vec4<f32>(v.pos, 1.0);
  o.col = v.col * mdl.color.rgb;
  return o;
}
@fragment fn fs(in: VOut) -> @location(0) vec4<f32> {
  return vec4<f32>(in.col, mdl.color.a);
}
`;

const DO_SHADER = WGSL_COMMON + /* wgsl */ `
struct DOParams { dims: vec4<f32>, } // nx, nz, warn, alpha
@group(1) @binding(0) var<uniform> dp: DOParams;
@group(1) @binding(1) var doTex: texture_2d<f32>;
struct VIn { @location(0) pos: vec3<f32>, @location(1) uv: vec2<f32>, }
struct VOut { @builtin(position) clip: vec4<f32>, @location(0) uv: vec2<f32>, }
@vertex fn vs(v: VIn) -> VOut {
  var o: VOut;
  o.clip = cam.viewProj * vec4<f32>(v.pos, 1.0);
  o.uv = v.uv;
  return o;
}
@fragment fn fs(in: VOut) -> @location(0) vec4<f32> {
  let nx = i32(dp.dims.x); let nz = i32(dp.dims.y);
  let cx = clamp(i32(in.uv.x * f32(nx - 1)), 0, nx - 1);
  let cy = clamp(i32(in.uv.y * f32(nz - 1)), 0, nz - 1);
  let c = textureLoad(doTex, vec2<i32>(cx, cy), 0);
  return vec4<f32>(c.rgb, dp.dims.w);
}
`;

const BUBBLE_SHADER = WGSL_COMMON + /* wgsl */ `
struct Bubble { p: vec4<f32>, }
@group(1) @binding(0) var<storage, read> bubbles: array<Bubble>;
struct BIn { @location(0) corner: vec2<f32>, @builtin(instance_index) ii: u32, }
struct BOut { @builtin(position) clip: vec4<f32>, @location(0) uv: vec2<f32>, }
@vertex fn vs(v: BIn) -> BOut {
  let b = bubbles[v.ii];
  let bp = b.p;
  var vp = cam.view * vec4<f32>(bp.xyz, 1.0);
  vp.xy += v.corner * bp.w;
  var o: BOut;
  o.clip = cam.proj * vp;
  o.uv = v.corner * 0.5 + vec2<f32>(0.5, 0.5);
  return o;
}
@fragment fn fs(in: BOut) -> @location(0) vec4<f32> {
  let d = length(in.uv - vec2<f32>(0.5)) * 2.0;
  if (d > 1.0) { discard; }
  let rim = smoothstep(0.5, 0.9, d) * (1.0 - smoothstep(0.92, 1.0, d));
  let core = (1.0 - smoothstep(0.0, 0.75, d)) * 0.10;
  let hi = smoothstep(0.30, 0.0, length(in.uv - vec2<f32>(0.34, 0.66)));
  let a = clamp(rim * 0.75 + core + hi * 0.85, 0.0, 1.0) * 0.85;
  return vec4<f32>(vec3<f32>(0.72, 0.9, 1.0), a);
}
`;

// ---------- 几何构建辅助 ----------
interface Geo {
  pos: number[]; nrm: number[]; col: number[]; idx: number[];
}
function newGeo(): Geo { return { pos: [], nrm: [], col: [], idx: [] }; }
function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
function pushVertex(g: Geo, p: [number, number, number], n: [number, number, number], c: [number, number, number]): number {
  g.pos.push(p[0], p[1], p[2]); g.nrm.push(n[0], n[1], n[2]); g.col.push(c[0], c[1], c[2]);
  return g.pos.length / 3 - 1;
}
/**  oriented box：中心 center，三个单位基轴 ax/ay/az，半长 half，颜色 */
function addBox(
  g: Geo, center: [number, number, number],
  ax: [number, number, number], ay: [number, number, number], az: [number, number, number],
  half: [number, number, number], color: [number, number, number],
): void {
  const corners: Array<[number, number, number]> = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    corners.push([
      center[0] + ax[0] * half[0] * sx + ay[0] * half[1] * sy + az[0] * half[2] * sz,
      center[1] + ax[1] * half[0] * sx + ay[1] * half[1] * sy + az[1] * half[2] * sz,
      center[2] + ax[2] * half[0] * sx + ay[2] * half[1] * sy + az[2] * half[2] * sz,
    ]);
  }
  // 角点索引：bit0=ax(sx), bit1=ay(sy), bit2=az(sz)
  const faces: Array<{ n: [number, number, number]; ids: [number, number, number, number] }> = [
    { n: ax, ids: [1, 5, 7, 3] },       // +ax
    { n: [-ax[0], -ax[1], -ax[2]], ids: [0, 2, 6, 4] },
    { n: ay, ids: [2, 3, 7, 6] },       // +ay
    { n: [-ay[0], -ay[1], -ay[2]], ids: [0, 4, 5, 1] },
    { n: az, ids: [4, 6, 7, 5] },       // +az
    { n: [-az[0], -az[1], -az[2]], ids: [0, 1, 3, 2] },
  ];
  for (const f of faces) {
    const base = g.pos.length / 3;
    for (const ci of f.ids) pushVertex(g, corners[ci], f.n, color);
    g.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}
/** 沿任意轴的圆柱（含盖） */
function addCylinder(
  g: Geo, center: [number, number, number], axis: [number, number, number],
  radius: number, height: number, seg: number, color: [number, number, number],
): void {
  const [ax, ay, az] = (() => {
    const a = axis;
    const ref: [number, number, number] = Math.abs(a[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const u: [number, number, number] = [
      ref[1] * a[2] - ref[2] * a[1], ref[2] * a[0] - ref[0] * a[2], ref[0] * a[1] - ref[1] * a[0],
    ];
    const ul = Math.hypot(...u) || 1; u[0] /= ul; u[1] /= ul; u[2] /= ul;
    const v: [number, number, number] = [
      a[1] * u[2] - a[2] * u[1], a[2] * u[0] - a[0] * u[2], a[0] * u[1] - a[1] * u[0],
    ];
    return [u, v, a] as [[number, number, number], [number, number, number], [number, number, number]];
  })();
  const hh = height / 2;
  const ringBottom: number[] = [], ringTop: number[] = [];
  for (let i = 0; i <= seg; i++) {
    const t = (i / seg) * Math.PI * 2;
    const rx = Math.cos(t) * radius, ry = Math.sin(t) * radius;
    const n: [number, number, number] = [ax[0] * Math.cos(t) + ay[0] * Math.sin(t), ax[1] * Math.cos(t) + ay[1] * Math.sin(t), ax[2] * Math.cos(t) + ay[2] * Math.sin(t)];
    const pb: [number, number, number] = [
      center[0] + az[0] * -hh + n[0] * radius, center[1] + az[1] * -hh + n[1] * radius, center[2] + az[2] * -hh + n[2] * radius,
    ];
    const pt: [number, number, number] = [pb[0] + az[0] * height, pb[1] + az[1] * height, pb[2] + az[2] * height];
    ringBottom.push(pushVertex(g, pb, n, color));
    ringTop.push(pushVertex(g, pt, n, color));
  }
  for (let i = 0; i < seg; i++) {
    const b0 = ringBottom[i], b1 = ringBottom[i + 1], t0 = ringTop[i], t1 = ringTop[i + 1];
    g.idx.push(b0, t0, b1, b1, t0, t1);
  }
  // 盖
  const cb = pushVertex(g, [center[0] - az[0] * hh, center[1] - az[1] * hh, center[2] - az[2] * hh], [-az[0], -az[1], -az[2]], color);
  const ct = pushVertex(g, [center[0] + az[0] * hh, center[1] + az[1] * hh, center[2] + az[2] * hh], az, color);
  for (let i = 0; i < seg; i++) {
    g.idx.push(cb, ringBottom[i + 1], ringBottom[i]);
    g.idx.push(ct, ringTop[i], ringTop[i + 1]);
  }
  void ax; void ay; void az;
}

interface GpuMesh {
  vbuf: GPUBuffer;
  ibuf: GPUBuffer;
  indexCount: number;
  modelBuf: GPUBuffer;
  modelBg: GPUBindGroup;
  modelData: Float32Array;
  rotor?: { id: string; axis: [number, number, number]; base: Float32Array; speed: number; angle: number };
}

interface Dolayer {
  vbuf: GPUBuffer; ibuf: GPUBuffer; indexCount: number;
  tex: GPUTexture;
  paramsBuf: GPUBuffer;
  bg: GPUBindGroup;
  staging: Uint8Array;
  rowBytes: number;
  k: number;
}

export async function createWebGPUView(canvas: HTMLCanvasElement): Promise<SimView | null> {
  if (!navigator.gpu) return null;
  let adapter: GPUAdapter | null = null;
  try {
    adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  } catch { adapter = null; }
  if (!adapter) return null;
  let device: GPUDevice;
  try {
    device = await adapter.requestDevice();
  } catch { return null; }
  const context = canvas.getContext('webgpu');
  if (!context) return null;
  device.addEventListener('uncapturederror', (e) => {
    // 异步 GPU 校验/着色器错误输出到控制台，便于诊断（不影响回退逻辑）
    console.error('WebGPU uncaptured error:', (e as GPUUncapturedErrorEvent).error?.message ?? e);
  });
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  // ---------- 管线/布局 ----------
  const camLayout = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
  });
  const modelLayout = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
  });
  const doLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
    ] as GPUBindGroupLayoutEntry[],
  });
  const bubbleLayout = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } }],
  });
  const camBuf = device.createBuffer({ size: CAM_UBO_SIZE + 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const camBg = device.createBindGroup({ layout: camLayout, entries: [{ binding: 0, resource: { buffer: camBuf } }] });

  const meshModule = device.createShaderModule({ code: MESH_SHADER });
  const colorModule = device.createShaderModule({ code: COLOR_SHADER });
  const doModule = device.createShaderModule({ code: DO_SHADER });
  const bubbleModule = device.createShaderModule({ code: BUBBLE_SHADER });

  const meshVertexLayout: GPUVertexBufferLayout = {
    arrayStride: 36,
    attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x3' },
      { shaderLocation: 1, offset: 12, format: 'float32x3' },
      { shaderLocation: 2, offset: 24, format: 'float32x3' },
    ],
  };
  const doVertexLayout: GPUVertexBufferLayout = {
    arrayStride: 20,
    attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x3' },
      { shaderLocation: 1, offset: 12, format: 'float32x2' },
    ],
  };
  const cornerLayout: GPUVertexBufferLayout = {
    arrayStride: 8,
    attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }],
  };

  const meshPipe = device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [camLayout, modelLayout] }),
    vertex: { module: meshModule, entryPoint: 'vs', buffers: [meshVertexLayout] },
    fragment: { module: meshModule, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
  });
  const colorPipe = device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [camLayout, modelLayout] }),
    vertex: { module: colorModule, entryPoint: 'vs', buffers: [meshVertexLayout] },
    fragment: {
      module: colorModule, entryPoint: 'fs', targets: [{
        format,
        blend: {
          color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        },
      }],
    },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' },
  });
  const doPipe = device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [camLayout, doLayout] }),
    vertex: { module: doModule, entryPoint: 'vs', buffers: [doVertexLayout] },
    fragment: {
      module: doModule, entryPoint: 'fs', targets: [{
        format,
        blend: {
          color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        },
      }],
    },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' },
  });
  const bubblePipe = device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [camLayout, bubbleLayout] }),
    vertex: { module: bubbleModule, entryPoint: 'vs', buffers: [cornerLayout] },
    fragment: {
      module: bubbleModule, entryPoint: 'fs', targets: [{
        format,
        blend: {
          color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        },
      }],
    },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' },
  });

  // 气泡角点缓冲（6 顶点/粒子 Billboard）
  const cornerData = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);
  const cornerBuf = device.createBuffer({ size: cornerData.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(cornerBuf, 0, cornerData);
  const bubbleBuf = device.createBuffer({
    size: BUBBLE_COUNT * 16,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const bubbleBg = device.createBindGroup({ layout: bubbleLayout, entries: [{ binding: 0, resource: { buffer: bubbleBuf } }] });

  let depthTex: GPUTexture | null = null;
  let width = 0, height = 0, dpr = 1;
  const staticMeshes: GpuMesh[] = [];
  const rotorMeshes: GpuMesh[] = [];
  let colorMeshes: GpuMesh[] = [];
  let doLayers: Dolayer[] = [];
  let scenePond: Pond | null = null;

  function makeMesh(g: Geo, dynamicModel = false): GpuMesh {
    const vdata = new Float32Array(g.pos.length / 3 * 9);
    for (let i = 0; i < g.pos.length / 3; i++) {
      vdata[i * 9 + 0] = g.pos[i * 3]; vdata[i * 9 + 1] = g.pos[i * 3 + 1]; vdata[i * 9 + 2] = g.pos[i * 3 + 2];
      vdata[i * 9 + 3] = g.nrm[i * 3]; vdata[i * 9 + 4] = g.nrm[i * 3 + 1]; vdata[i * 9 + 5] = g.nrm[i * 3 + 2];
      vdata[i * 9 + 6] = g.col[i * 3]; vdata[i * 9 + 7] = g.col[i * 3 + 1]; vdata[i * 9 + 8] = g.col[i * 3 + 2];
    }
    const vbuf = device.createBuffer({ size: vdata.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(vbuf, 0, vdata);
    const ibuf = device.createBuffer({ size: g.idx.length * 4, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(ibuf, 0, new Uint32Array(g.idx));
    const modelData = new Float32Array(MODEL_UBO_SIZE / 4);
    modelData.set(mat4Identity(), 0);
    modelData[64 / 4 + 0] = 1; modelData[64 / 4 + 1] = 1; modelData[64 / 4 + 2] = 1; modelData[64 / 4 + 3] = 1;
    const modelBuf = device.createBuffer({ size: MODEL_UBO_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(modelBuf, 0, modelData);
    const modelBg = device.createBindGroup({ layout: modelLayout, entries: [{ binding: 0, resource: { buffer: modelBuf } }] });
    void dynamicModel;
    return { vbuf, ibuf, indexCount: g.idx.length, modelBuf, modelBg, modelData };
  }

  function setModelColor(m: GpuMesh, r: number, g: number, b: number, a = 1): void {
    m.modelData[16] = r; m.modelData[17] = g; m.modelData[18] = b; m.modelData[19] = a;
    device.queue.writeBuffer(m.modelBuf, 0, m.modelData as unknown as BufferSource);
  }

  function setScene(pond: Pond, aerators: Aerator[], engine: DOEngine): void {
    scenePond = pond;
    // 清理旧资源（简化：页面每次新建 view，这里通常只调一次）
    for (const m of [...staticMeshes, ...rotorMeshes, ...colorMeshes]) { m.vbuf.destroy(); m.ibuf.destroy(); m.modelBuf.destroy(); }
    for (const d of doLayers) { d.vbuf.destroy(); d.ibuf.destroy(); d.tex.destroy(); d.paramsBuf.destroy(); }
    staticMeshes.length = 0; rotorMeshes.length = 0; colorMeshes.length = 0; doLayers = [];

    const b = { w: engine.grid.bboxW, h: engine.grid.bboxH, minX: -engine.grid.bboxW / 2, minY: -engine.grid.bboxH / 2 };
    const depth = pond.depth;
    const up: [number, number, number] = [0, 1, 0];

    // ---- 塘底 ----
    {
      const { pts, tris } = shapeTriangles(pond.shape);
      const g = newGeo();
      const bc = hexRgb(BOTTOM_INFO[pond.bottom].color);
      for (const p of pts) pushVertex(g, [p.x, -depth, p.y], up, bc);
      g.idx = [...tris];
      staticMeshes.push(makeMesh(g));
    }
    // ---- 岸坎（轮廓墙 + 顶沿）；必须用纯周长轮廓，不能用含扇形中心的三角化点集 ----
    {
      const outline = shapeOutline(pond.shape);
      const g = newGeo();
      const earth = hexRgb('#5b4632');
      const grass = hexRgb('#3f5a3a');
      const bankH = 0.9;
      for (let i = 0; i < outline.length; i++) {
        const p0 = outline[i], p1 = outline[(i + 1) % outline.length];
        const edgeLen = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1;
        const nx = (p1.y - p0.y) / edgeLen, nz = -(p1.x - p0.x) / edgeLen; // 外法向近似
        // 墙
        const base = g.pos.length / 3;
        pushVertex(g, [p0.x, -0.05, p0.y], [nx, 0, nz], earth);
        pushVertex(g, [p1.x, -0.05, p1.y], [nx, 0, nz], earth);
        pushVertex(g, [p1.x, bankH, p1.y], [nx, 0, nz], earth);
        pushVertex(g, [p0.x, bankH, p0.y], [nx, 0, nz], earth);
        g.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
        // 顶沿（向内外各 0.6m 的条带）
        const inX = -nx, inZ = -nz, w = 0.7;
        const tbase = g.pos.length / 3;
        pushVertex(g, [p0.x + nx * w, bankH, p0.y + nz * w], up, grass);
        pushVertex(g, [p1.x + nx * w, bankH, p1.y + nz * w], up, grass);
        pushVertex(g, [p1.x + inX * w, bankH, p1.y + inZ * w], up, grass);
        pushVertex(g, [p0.x + inX * w, bankH, p0.y + inZ * w], up, grass);
        g.idx.push(tbase, tbase + 1, tbase + 2, tbase, tbase + 2, tbase + 3);
      }
      staticMeshes.push(makeMesh(g));
    }
    // ---- 水面（透明） ----
    {
      const { pts, tris } = shapeTriangles(pond.shape);
      const g = newGeo();
      const wc: [number, number, number] = [0.10, 0.32, 0.45];
      for (const p of pts) pushVertex(g, [p.x, 0.03, p.y], up, wc);
      g.idx = [...tris];
      const m = makeMesh(g);
      setModelColor(m, 1, 1, 1, 0.14);
      colorMeshes.push(m);
    }
    // ---- DO 分层平面 + 纹理 ----
    const { nx, nz, nl, layerThick } = engine.grid;
    for (let k = 0; k < nl; k++) {
      const { pts, tris } = shapeTriangles(pond.shape);
      const g = newGeo();
      const y = -(k + 0.5) * layerThick;
      for (const p of pts) {
        const uv: [number, number] = [(p.x - b.minX) / b.w, (p.y - b.minY) / b.h];
        // DO 顶点布局：pos3 + uv2（复用自定义缓冲）
        g.pos.push(p.x, y, p.y); g.nrm.push(uv[0], uv[1], 0); g.col.push(0, 0, 0);
      }
      g.idx = [...tris];
      // 手工建 DO 顶点缓冲（stride 20）
      const vdata = new Float32Array(pts.length * 5);
      for (let i = 0; i < pts.length; i++) {
        vdata[i * 5 + 0] = g.pos[i * 3]; vdata[i * 5 + 1] = g.pos[i * 3 + 1]; vdata[i * 5 + 2] = g.pos[i * 3 + 2];
        vdata[i * 5 + 3] = g.nrm[i * 3]; vdata[i * 5 + 4] = g.nrm[i * 3 + 1];
      }
      const vbuf = device.createBuffer({ size: vdata.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(vbuf, 0, vdata);
      const ibuf = device.createBuffer({ size: g.idx.length * 4, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(ibuf, 0, new Uint32Array(g.idx));
      const tex = device.createTexture({
        size: [nx, nz, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      const paramsData = new Float32Array([nx, nz, 4.0, 0.8]);
      const paramsBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(paramsBuf, 0, paramsData);
      const bg = device.createBindGroup({
        layout: doLayout,
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 1, resource: tex.createView() },
        ],
      });
      const rowBytes = Math.ceil((nx * 4) / 256) * 256; // WebGPU 行跨度 256 对齐
      doLayers.push({ vbuf, ibuf, indexCount: g.idx.length, tex, paramsBuf, bg, staging: new Uint8Array(rowBytes * nz), rowBytes, k });
    }
    // ---- 增氧设备 ----
    for (const a of aerators) {
      const w = normToWorldLocal(a.nx, a.ny, pond);
      const f: [number, number, number] = [Math.cos(a.angle), 0, Math.sin(a.angle)];
      const p: [number, number, number] = [-Math.sin(a.angle), 0, Math.cos(a.angle)];
      const C: [number, number, number] = [w.x, 0, w.y];
      const spec0 = AERATOR_SPECS[a.kind];
      const red = hexRgb('#d8492f');
      const dark = hexRgb('#26323e');
      const metal = hexRgb('#c7ccd4');
      if (a.kind === 'paddle') {
        const g = newGeo();
        // 双浮筒（沿流向）
        addBox(g, [C[0] + p[0] * 0.95, 0.02, C[2] + p[2] * 0.95], f, up, p, [1.25, 0.17, 0.26], red);
        addBox(g, [C[0] - p[0] * 0.95, 0.02, C[2] - p[2] * 0.95], f, up, p, [1.25, 0.17, 0.26], red);
        // 机架/电机
        addBox(g, [C[0], 0.42, C[2]], f, up, p, [0.55, 0.34, 0.5], dark);
        addBox(g, [C[0], 0.72, C[2]], f, up, p, [0.3, 0.12, 0.3], metal);
        staticMeshes.push(makeMesh(g));
        // 转轮（局部轴 X = 轮轴 → 映射到 p）
        const rg = newGeo();
        addCylinder(rg, [0, 0, 0], [1, 0, 0], 0.11, 1.9, 12, dark);
        for (let i = 0; i < 8; i++) {
          const th = (i / 8) * Math.PI * 2;
          const ry: [number, number, number] = [0, Math.cos(th), Math.sin(th)];
          const tg: [number, number, number] = [0, -Math.sin(th), Math.cos(th)];
          addBox(rg, [0, ry[1] * 0.42, ry[2] * 0.42], [1, 0, 0], ry, tg, [0.92, 0.05, 0.26], metal);
        }
        const rm = makeMesh(rg);
        const base = mat4Basis(p, up, f, [C[0], -0.26, C[2]]);
        rm.rotor = { id: a.id, axis: [1, 0, 0], base, speed: 7.5, angle: Math.random() * 6 };
        rotorMeshes.push(rm);
      } else if (a.kind === 'impeller') {
        const g = newGeo();
        addCylinder(g, [C[0], 0.06, C[2]], up, 0.78, 0.22, 20, hexRgb('#f0b93e')); // 浮圈
        addCylinder(g, [C[0], 0.52, C[2]], up, 0.27, 0.72, 14, dark); // 电机
        addCylinder(g, [C[0], -0.28, C[2]], up, 0.05, 0.9, 8, metal); // 轴
        staticMeshes.push(makeMesh(g));
        // 叶轮（绕 Y）
        const rg = newGeo();
        addCylinder(rg, [0, 0, 0], up, 0.13, 0.14, 10, dark);
        for (let i = 0; i < 6; i++) {
          const th = (i / 6) * Math.PI * 2;
          const rad: [number, number, number] = [Math.cos(th), 0, Math.sin(th)];
          const tan: [number, number, number] = [-Math.sin(th), 0, Math.cos(th)];
          addBox(rg, [rad[0] * 0.34, 0, rad[2] * 0.34], rad, up, tan, [0.34, 0.045, 0.13], metal);
        }
        const rm = makeMesh(rg);
        rm.rotor = { id: a.id, axis: [0, 1, 0], base: mat4Translate(C[0], -0.62, C[2]), speed: 9.0, angle: Math.random() * 6 };
        rotorMeshes.push(rm);
      } else {
        // 微孔管：沿 f 的底部管段 + 接口
        const g = newGeo();
        const half = a.spec / 2;
        addBox(g, [C[0], -depth + 0.12, C[2]], f, up, p, [half, 0.05, 0.05], hexRgb('#202a33'));
        addCylinder(g, [C[0], -depth + 0.12, C[2]], up, 0.12, 0.2, 10, dark);
        // 岸边鼓风机小箱（放在中心沿 p 方向 2m 的塘边内？放在设备点上方水面浮台）
        addBox(g, [C[0], 0.25, C[2]], f, up, p, [0.4, 0.3, 0.4], hexRgb('#3a7d44'));
        staticMeshes.push(makeMesh(g));
      }
      void spec0;
    }
    resize();
  }

  function normToWorldLocal(nx: number, ny: number, pond: Pond): { x: number; y: number } {
    // 与 geometry.shapeBBox 同语义：归一化坐标 -> 中心原点世界坐标
    const s = pond.shape;
    let minX = 0, maxX = 0, minY = 0, maxY = 0;
    if (s.kind === 'rect') { minX = -(s.width ?? 0) / 2; maxX = (s.width ?? 0) / 2; minY = -(s.length ?? 0) / 2; maxY = (s.length ?? 0) / 2; }
    else if (s.kind === 'circle') { const r = s.radius ?? 0; minX = -r; maxX = r; minY = -r; maxY = r; }
    else {
      const pts = s.points ?? [];
      minX = Infinity; maxX = -Infinity; minY = Infinity; maxY = -Infinity;
      for (const pt of pts) { minX = Math.min(minX, pt.x); maxX = Math.max(maxX, pt.x); minY = Math.min(minY, pt.y); maxY = Math.max(maxY, pt.y); }
    }
    return { x: minX + nx * (maxX - minX), y: minY + ny * (maxY - minY) };
  }

  function resize(): void {
    const cw = canvas.clientWidth || canvas.parentElement?.clientWidth || 800;
    const ch = canvas.clientHeight || canvas.parentElement?.clientHeight || 600;
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w2 = Math.max(2, Math.floor(cw * dpr));
    const h2 = Math.max(2, Math.floor(ch * dpr));
    if (w2 === width && h2 === height) return;
    width = w2; height = h2;
    canvas.width = w2; canvas.height = h2;
    if (depthTex) depthTex.destroy();
    depthTex = device.createTexture({ size: [w2, h2], format: 'depth24plus', usage: GPUTextureUsage.RENDER_ATTACHMENT });
  }

  let frameCount = 0;
  function render(f: ViewFrame): void {
    resize();
    const { engine, bubbles, camera, options, time } = f;
    // 相机 UBO
    const aspect = width / height;
    const cm = camera.matrices(aspect);
    const camData = new Float32Array(CAM_UBO_SIZE / 4 + 16);
    camData.set(cm.viewProj, 0);
    camData.set(cm.view, 16);
    camData.set(cm.proj, 32);
    camData[48] = cm.right[0]; camData[49] = cm.right[1]; camData[50] = cm.right[2]; camData[51] = 0;
    camData[52] = cm.up[0]; camData[53] = cm.up[1]; camData[54] = cm.up[2]; camData[55] = 0;
    device.queue.writeBuffer(camBuf, 0, camData);

    // DO 纹理上传（CPU 端烘焙色标 + 4 阈值等值线，rgba8unorm）+ 参数
    if (options.showDO && doLayers.length > 0) {
      const g = engine.grid;
      const warn = engine.cfg.settings.doWarning;
      const rgb: [number, number, number] = [0, 0, 0];
      for (const dl of doLayers) {
        const start = dl.k * g.nx * g.nz;
        for (let j = 0; j < g.nz; j++) {
          for (let i = 0; i < g.nx; i++) {
            const c = engine.C[start + j * g.nx + i];
            doColor(c, rgb);
            let r = rgb[0], gg = rgb[1], bb = rgb[2];
            const dc = Math.abs(c - warn);
            if (dc < 0.12) { const t = (1 - dc / 0.12) * 0.9; r += (255 - r) * t; gg += (42 - gg) * t; bb += (30 - bb) * t; }
            const p4 = j * dl.rowBytes + i * 4;
            dl.staging[p4] = r; dl.staging[p4 + 1] = gg; dl.staging[p4 + 2] = bb; dl.staging[p4 + 3] = 255;
          }
        }
        device.queue.writeTexture(
          { texture: dl.tex },
          dl.staging as unknown as BufferSource,
          { offset: 0, bytesPerRow: dl.rowBytes, rowsPerImage: g.nz },
          { width: g.nx, height: g.nz, depthOrArrayLayers: 1 },
        );
        const alpha = options.layer < 0 ? 0.62 : (dl.k === options.layer ? 0.95 : 0.10);
        const pd = new Float32Array([g.nx, g.nz, warn, alpha]);
        device.queue.writeBuffer(dl.paramsBuf, 0, pd);
      }
    }
    // 气泡缓冲
    if (options.showBubbles) device.queue.writeBuffer(bubbleBuf, 0, bubbles.data as unknown as BufferSource);

    // 转子动画（角度由绝对时间驱动，停机时冻结在当前相位）+ 设备明暗
    const onIds = new Set(engine.activeAeratorIds());
    for (const rm of rotorMeshes) {
      const rot = rm.rotor!;
      const on = onIds.has(rot.id);
      rot.angle = on ? time * rot.speed : rot.angle;
      let model: Float32Array;
      if (rot.axis[1] === 1) {
        model = mat4Multiply(rot.base, mat4RotateY(rot.angle));
      } else {
        model = mat4Multiply(rot.base, mat4RotateAxis(rot.axis, rot.angle));
      }
      rm.modelData.set(model, 0);
      setModelColor(rm, on ? 1 : 0.5, on ? 1 : 0.5, on ? 1 : 0.5, 1);
    }

    const view = context!.getCurrentTexture();
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: view.createView(),
        clearValue: { r: 0.024, g: 0.055, b: 0.09, a: 1 },
        loadOp: 'clear', storeOp: 'store',
      }],
      depthStencilAttachment: {
        view: depthTex!.createView(),
        depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store',
      },
    });

    // 1) 不透明 mesh（塘底/岸坎/设备静态+转子）
    pass.setPipeline(meshPipe);
    pass.setBindGroup(0, camBg);
    for (const m of staticMeshes) {
      pass.setBindGroup(1, m.modelBg);
      pass.setVertexBuffer(0, m.vbuf);
      pass.setIndexBuffer(m.ibuf, 'uint32');
      pass.drawIndexed(m.indexCount);
    }
    for (const m of rotorMeshes) {
      pass.setBindGroup(1, m.modelBg);
      pass.setVertexBuffer(0, m.vbuf);
      pass.setIndexBuffer(m.ibuf, 'uint32');
      pass.drawIndexed(m.indexCount);
    }
    // 2) 水面（透明）
    pass.setPipeline(colorPipe);
    for (const m of colorMeshes) {
      pass.setBindGroup(1, m.modelBg);
      pass.setVertexBuffer(0, m.vbuf);
      pass.setIndexBuffer(m.ibuf, 'uint32');
      pass.drawIndexed(m.indexCount);
    }
    // 3) DO 分层（透明，底→表）
    if (options.showDO) {
      pass.setPipeline(doPipe);
      for (let ki = doLayers.length - 1; ki >= 0; ki--) {
        const dl = doLayers[ki];
        pass.setBindGroup(0, camBg);
        pass.setBindGroup(1, dl.bg);
        pass.setVertexBuffer(0, dl.vbuf);
        pass.setIndexBuffer(dl.ibuf, 'uint32');
        pass.drawIndexed(dl.indexCount);
      }
    }
    // 4) 气泡
    if (options.showBubbles) {
      pass.setPipeline(bubblePipe);
      pass.setBindGroup(0, camBg);
      pass.setBindGroup(1, bubbleBg);
      pass.setVertexBuffer(0, cornerBuf);
      pass.draw(6, bubbles.count);
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
    frameCount++;
    void frameCount;
  }

  function dispose(): void {
    try { device.destroy(); } catch { /* noop */ }
  }

  return { kind: 'webgpu', setScene, resize, render, dispose };
}
