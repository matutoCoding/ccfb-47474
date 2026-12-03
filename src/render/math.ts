// 极简 4x4 矩阵/向量工具（列主序，供 WebGPU 统一缓冲使用）
export type Mat4 = Float32Array; // 16

export function mat4Identity(): Mat4 {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

export function mat4Multiply(a: Mat4, b: Mat4, out: Mat4 = new Float32Array(16)): Mat4 {
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

/** 透视投影矩阵（WebGPU 约定：NDC z ∈ [0,1]，近裁剪映射 0、远裁剪映射 1） */
export function mat4Perspective(fovyRad: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovyRad / 2);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  // WebGPU（DirectX 风格）深度映射：z_ndc = far*(d-near)/((far-near)*d)
  m[10] = far / (near - far);
  m[11] = -1;
  m[14] = (far * near) / (near - far);
  return m;
}

export function vec3Norm(x: number, y: number, z: number): [number, number, number] {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

/** 视线矩阵（右手系，相机看向 target；WebGPU 用 [0,1] 深度，z 方向约定与 GL 相同的 lookAt） */
export function mat4LookAt(eye: [number, number, number], target: [number, number, number], up: [number, number, number]): Mat4 {
  const z = vec3Norm(eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]);
  const x = vec3Norm(
    up[1] * z[2] - up[2] * z[1],
    up[2] * z[0] - up[0] * z[2],
    up[0] * z[1] - up[1] * z[0],
  );
  const y: [number, number, number] = [
    z[1] * x[2] - z[2] * x[1],
    z[2] * x[0] - z[0] * x[2],
    z[0] * x[1] - z[1] * x[0],
  ];
  const m = new Float32Array(16);
  m[0] = x[0]; m[1] = y[0]; m[2] = z[0]; m[3] = 0;
  m[4] = x[1]; m[5] = y[1]; m[6] = z[1]; m[7] = 0;
  m[8] = x[2]; m[9] = y[2]; m[10] = z[2]; m[11] = 0;
  m[12] = -(x[0] * eye[0] + x[1] * eye[1] + x[2] * eye[2]);
  m[13] = -(y[0] * eye[0] + y[1] * eye[1] + y[2] * eye[2]);
  m[14] = -(z[0] * eye[0] + z[1] * eye[1] + z[2] * eye[2]);
  m[15] = 1;
  return m;
}

/** 平移矩阵 */
export function mat4Translate(x: number, y: number, z: number): Mat4 {
  const m = mat4Identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
}

/** 绕 Y 轴旋转（角度弧度） */
export function mat4RotateY(rad: number): Mat4 {
  const m = mat4Identity();
  const c = Math.cos(rad), s = Math.sin(rad);
  m[0] = c; m[2] = -s;
  m[8] = s; m[10] = c;
  return m;
}

/** 绕任意轴旋转（轴需归一化） */
export function mat4RotateAxis(axis: [number, number, number], rad: number): Mat4 {
  const [x, y, z] = axis;
  const c = Math.cos(rad), s = Math.sin(rad), t = 1 - c;
  const m = mat4Identity();
  m[0] = t * x * x + c; m[1] = t * x * y + s * z; m[2] = t * x * z - s * y;
  m[4] = t * x * y - s * z; m[5] = t * y * y + c; m[6] = t * y * z + s * x;
  m[8] = t * x * z + s * y; m[9] = t * y * z - s * x; m[10] = t * z * z + c;
  return m;
}

/** 由三个正交基向量 + 位置构造模型矩阵（列主序：列=轴） */
export function mat4Basis(
  ax: [number, number, number], ay: [number, number, number], az: [number, number, number],
  pos: [number, number, number],
): Mat4 {
  const m = new Float32Array(16);
  m[0] = ax[0]; m[1] = ax[1]; m[2] = ax[2]; m[3] = 0;
  m[4] = ay[0]; m[5] = ay[1]; m[6] = ay[2]; m[7] = 0;
  m[8] = az[0]; m[9] = az[1]; m[10] = az[2]; m[11] = 0;
  m[12] = pos[0]; m[13] = pos[1]; m[14] = pos[2]; m[15] = 1;
  return m;
}

export function mat4Scale(s: number): Mat4 {
  const m = mat4Identity();
  m[0] = m[5] = m[10] = s;
  return m;
}
