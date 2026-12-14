// Real-world depth occlusion from WebXR depth sensing (cpu-optimized path).
// One shared set of uniforms is injected into every material, so a real object
// (a hand, a mug, a chair leg) in front of the garden hides the virtual pixels behind it.
import * as THREE from 'three';

function emptyTex() {
  const t = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.needsUpdate = true;
  return t;
}

export const occ = {
  on: { value: 0 },
  tex: { value: emptyTex() },
  uv: { value: new THREE.Matrix4() },
  raw: { value: 0.001 },
  size: { value: new THREE.Vector2(1, 1) },
  vp: { value: new THREE.Vector4(0, 0, 1, 1) },
  fmt: { value: 0 }, // 0 = luminance-alpha uint16 packed in RG8, 1 = float32 in R32F
  _buf: null, _w: 0, _h: 0, _fmt: -1,
};

export function occUniforms() {
  return { uOccOn: occ.on, uOccTex: occ.tex, uOccUV: occ.uv, uOccRaw: occ.raw, uOccSize: occ.size, uOccVP: occ.vp, uOccFmt: occ.fmt };
}

export const OCC_GLSL = /* glsl */`
uniform float uOccOn; uniform sampler2D uOccTex; uniform mat4 uOccUV; uniform float uOccRaw;
uniform vec2 uOccSize; uniform vec4 uOccVP; uniform float uOccFmt;
float occRead(vec2 t){ vec4 s = texture(uOccTex, t); float r = uOccFmt > 0.5 ? s.r : (s.r * 255.0 + s.g * 65280.0); return r * uOccRaw; }
float occDepthAt(vec2 uv){
  vec2 p = uv * uOccSize - 0.5; vec2 f = fract(p); vec2 b = (floor(p) + 0.5) / uOccSize; vec2 d = 1.0 / uOccSize;
  float a = occRead(b), c = occRead(b + vec2(d.x, 0.0)), e = occRead(b + vec2(0.0, d.y)), g = occRead(b + d);
  float m = max(max(a, c), max(e, g));
  a = a > 0.0 ? a : m; c = c > 0.0 ? c : m; e = e > 0.0 ? e : m; g = g > 0.0 ? g : m;
  return mix(mix(a, c, f.x), mix(e, g, f.x), f.y);
}
float occVis(float z){
  if (uOccOn < 0.5) return 1.0;
  vec2 nv = (gl_FragCoord.xy - uOccVP.xy) / uOccVP.zw; nv.y = 1.0 - nv.y;
  vec2 duv = (uOccUV * vec4(nv, 0.0, 1.0)).xy;
  if (duv.x < 0.0 || duv.y < 0.0 || duv.x > 1.0 || duv.y > 1.0) return 1.0;
  float real = occDepthAt(duv);
  if (real <= 0.0) return 1.0;
  // biased toward visible: things resting on the table must never flicker away
  return smoothstep(-0.045, -0.015, real - z);
}
float occDither(){ return fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))); }
`;

// Inject occlusion into a built-in material. mode: 'discard' (opaque, dithered) or 'alpha' (transparent).
// `extra(shader)` runs first so per-material shader edits compose with occlusion.
export function withOcclusion(mat, key, extra = null, mode = 'discard') {
  mat.onBeforeCompile = (sh) => {
    if (extra) extra(sh);
    Object.assign(sh.uniforms, occUniforms());
    sh.vertexShader = 'varying float vOccZ;\n' + sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n\tvOccZ = - mvPosition.z;');
    let fs = 'varying float vOccZ;\n' + OCC_GLSL + sh.fragmentShader;
    if (mode === 'discard') fs = fs.replace('void main() {', 'void main() {\n\tif ( occVis( vOccZ ) < occDither() ) discard;');
    else fs = fs.replace(/}\s*$/, '\tgl_FragColor.a *= occVis( vOccZ );\n}');
    sh.fragmentShader = fs;
  };
  mat.customProgramCacheKey = () => 'enc|' + key + '|' + mode;
  return mat;
}

// Upload one frame of CPU depth (XRCPUDepthInformation). Must run inside the XR frame callback.
export function uploadDepth(info, viewMatrixArray) {
  const w = info.width, h = info.height;
  const isFloat = info.data.byteLength === w * h * 4 ? 1 : 0;
  if (w !== occ._w || h !== occ._h || isFloat !== occ._fmt) {
    occ._w = w; occ._h = h; occ._fmt = isFloat;
    occ.tex.value.dispose();
    occ._buf = isFloat ? new Float32Array(w * h) : new Uint8Array(w * h * 2);
    const t = isFloat
      ? new THREE.DataTexture(occ._buf, w, h, THREE.RedFormat, THREE.FloatType)
      : new THREE.DataTexture(occ._buf, w, h, THREE.RGFormat, THREE.UnsignedByteType);
    t.minFilter = t.magFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.unpackAlignment = 1;
    occ.tex.value = t;
    occ.size.value.set(w, h);
    occ.fmt.value = isFloat;
  }
  if (isFloat) occ._buf.set(new Float32Array(info.data));
  else occ._buf.set(new Uint8Array(info.data));
  occ.tex.value.needsUpdate = true;
  occ.raw.value = info.rawValueToMeters;
  occ.uv.value.fromArray(viewMatrixArray || info.normDepthBufferFromNormView.matrix);
  occ.on.value = 1;
}
