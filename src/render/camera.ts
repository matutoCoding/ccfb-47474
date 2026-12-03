// 轨道相机：拖拽旋转 / 滚轮缩放 / 触屏双指缩放，输出视图投影矩阵与 billboard 基向量
import { Mat4, mat4LookAt, mat4Multiply, mat4Perspective } from './math';

export class OrbitCamera {
  theta = -0.7;        // 方位角
  phi = 0.95;          // 极角（从 +Y 轴）
  radius = 130;
  target: [number, number, number] = [0, -0.8, 0];
  minRadius = 12;
  maxRadius = 400;
  minPhi = 0.12;
  maxPhi = 1.45;
  private canvas: HTMLCanvasElement | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private lastPinch = 0;
  private onUserInteract?: () => void;

  attach(canvas: HTMLCanvasElement, onUserInteract?: () => void): void {
    this.canvas = canvas;
    this.onUserInteract = onUserInteract;
    canvas.style.touchAction = 'none';
    canvas.addEventListener('pointerdown', this.handleDown);
    window.addEventListener('pointermove', this.handleMove);
    window.addEventListener('pointerup', this.handleUp);
    window.addEventListener('pointercancel', this.handleUp);
    canvas.addEventListener('wheel', this.handleWheel, { passive: false });
  }

  detach(): void {
    const c = this.canvas;
    if (c) {
      c.removeEventListener('pointerdown', this.handleDown);
      c.removeEventListener('wheel', this.handleWheel);
    }
    window.removeEventListener('pointermove', this.handleMove);
    window.removeEventListener('pointerup', this.handleUp);
    window.removeEventListener('pointercancel', this.handleUp);
    this.pointers.clear();
  }

  reset(pondSize = 100, depth = 1.8): void {
    this.theta = -0.7;
    this.phi = 0.92;
    this.radius = pondSize * 1.35;
    this.target = [0, -depth * 0.35, 0];
  }

  setTopView(): void {
    this.phi = 0.18;
    this.theta = 0;
  }

  private handleDown = (e: PointerEvent): void => {
    this.canvas?.setPointerCapture?.(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.onUserInteract?.();
  };

  private handleMove = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (this.pointers.size === 1) {
      this.theta -= dx * 0.006;
      this.phi = Math.max(this.minPhi, Math.min(this.maxPhi, this.phi - dy * 0.005));
    } else if (this.pointers.size === 2) {
      const pts = [...this.pointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (this.lastPinch > 0) {
        this.radius = Math.max(this.minRadius, Math.min(this.maxRadius, this.radius * (this.lastPinch / dist)));
      }
      this.lastPinch = dist;
    }
  };

  private handleUp = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.lastPinch = 0;
  };

  private handleWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.radius = Math.max(this.minRadius, Math.min(this.maxRadius, this.radius * Math.exp(e.deltaY * 0.0011)));
    this.onUserInteract?.();
  };

  /** 计算 eye / view / proj / viewProj 与相机右、上向量（billboard 用） */
  matrices(aspect: number, fov = (50 * Math.PI) / 180): {
    view: Mat4; proj: Mat4; viewProj: Mat4;
    eye: [number, number, number]; right: [number, number, number]; up: [number, number, number];
  } {
    const sp = Math.sin(this.phi), cp = Math.cos(this.phi);
    const eye: [number, number, number] = [
      this.target[0] + this.radius * sp * Math.sin(this.theta),
      this.target[1] + this.radius * cp,
      this.target[2] + this.radius * sp * Math.cos(this.theta),
    ];
    const view = mat4LookAt(eye, this.target, [0, 1, 0]);
    const proj = mat4Perspective(fov, aspect, 0.5, 2000);
    const viewProj = mat4Multiply(proj, view);
    // 相机右/上（世界坐标）：由 view 矩阵的行/列推导
    const right: [number, number, number] = [view[0], view[4], view[8]];
    const up: [number, number, number] = [view[1], view[5], view[9]];
    return { view, proj, viewProj, eye, right, up };
  }
}
