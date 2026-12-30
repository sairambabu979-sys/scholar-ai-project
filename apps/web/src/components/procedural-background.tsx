"use client";

import { useEffect, useRef } from "react";

type GLState = {
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  uTime: WebGLUniformLocation | null;
  uResolution: WebGLUniformLocation | null;
  count: number;
  raf: number;
  ro: ResizeObserver;
};

const VERT = `#version 300 es
precision highp float;
layout(location=0) in vec2 a_corner;
layout(location=1) in vec2 a_center;
layout(location=2) in vec2 a_scale;
layout(location=3) in float a_rot;
layout(location=4) in float a_alpha;
layout(location=5) in float a_tone;

uniform vec2 u_resolution;
uniform float u_time;

out float v_alpha;
out float v_tone;
out vec2 v_pos;
out vec2 v_world;

void main() {
  float c = cos(a_rot);
  float s = sin(a_rot);
  vec2 p = a_corner * a_scale;
  p = vec2(p.x * c - p.y * s, p.x * s + p.y * c);

  // gentle procedural drift
  vec2 drift = vec2(
    sin(u_time * 0.12 + a_center.y * 2.0) * 10.0,
    cos(u_time * 0.10 + a_center.x * 2.0) * 10.0
  );
  vec2 world = a_center * u_resolution + drift + p;
  vec2 clip = (world / u_resolution) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  v_alpha = a_alpha;
  v_tone = a_tone;
  v_pos = a_corner;
  v_world = world;
}
`;

const FRAG = `#version 300 es
precision highp float;
in float v_alpha;
in float v_tone;
in vec2 v_pos;
in vec2 v_world;
out vec4 outColor;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(a, b, u.x) + (c - a) * u.y * (1.0 - u.x) + (d - b) * u.x * u.y;
}

void main() {
  // soft diamond/rounded-square mask
  float d = max(abs(v_pos.x), abs(v_pos.y));
  float edge = smoothstep(1.0, 0.55, d);
  float bevel = smoothstep(1.0, 0.35, d);

  // procedural PBR-like textures (albedo variation, roughness, normal perturbation)
  vec2 uv = v_world * 0.06;
  float n = noise(uv);
  float n2 = noise(uv * 2.7 + 7.3);
  float grain = mix(n, n2, 0.45);

  // normal from bevel + procedural texture
  vec2 g = vec2(dFdx(d), dFdy(d));
  vec3 N = normalize(vec3(-g * 2.2, 0.65));
  vec3 tN = normalize(vec3((grain - 0.5) * 0.35, (n2 - 0.5) * 0.35, 1.0));
  N = normalize(mix(N, tN, 0.25));

  vec3 L = normalize(vec3(-0.35, -0.45, 0.82));
  vec3 V = vec3(0.0, 0.0, 1.0);
  vec3 H = normalize(L + V);

  float NdotL = clamp(dot(N, L), 0.0, 1.0);
  float NdotH = clamp(dot(N, H), 0.0, 1.0);

  // material params: gold is more metallic/smoother, dark ink is rougher
  float metallic = mix(0.08, 0.85, v_tone);
  float roughness = mix(0.78, 0.28, v_tone) * (0.85 + grain * 0.3);
  float shininess = mix(18.0, 90.0, 1.0 - roughness);

  vec3 gold = vec3(0.83, 0.63, 0.12);
  vec3 ink = vec3(0.14, 0.14, 0.13);
  vec3 albedo = mix(ink, gold, v_tone);
  albedo *= 0.85 + grain * 0.25;

  vec3 F0 = mix(vec3(0.04), albedo, metallic);
  float specPow = pow(NdotH, shininess);
  vec3 spec = F0 * specPow * (0.25 + (1.0 - roughness) * 1.4);

  vec3 ambient = albedo * 0.55;
  vec3 diffuse = albedo * NdotL * (0.45 * (1.0 - metallic * 0.5));
  vec3 color = ambient + diffuse + spec;
  color += gold * bevel * 0.05 * v_tone;

  outColor = vec4(color, v_alpha * edge);
}
`;

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    console.warn(gl.getShaderInfoLog(s));
    gl.deleteShader(s);
    return null;
  }
  return s;
}

function makeProgram(gl: WebGL2RenderingContext): WebGLProgram | null {
  const vs = compile(gl, gl.VERTEX_SHADER, VERT);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return null;
  const p = gl.createProgram();
  if (!p) return null;
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    console.warn(gl.getProgramInfoLog(p));
    gl.deleteProgram(p);
    return null;
  }
  return p;
}

function mulberry32(seed: number) {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), t | 1);
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

type Density = "off" | "less" | "normal" | "more";

function readDensity(): Density {
  if (typeof window === "undefined") return "normal";
  const v = window.localStorage.getItem("scholar-bg-density");
  if (v === "off" || v === "less" || v === "normal" || v === "more") return v;
  return "normal";
}

function densityFactor(d: Density) {
  if (d === "off") return 0;
  if (d === "less") return 0.45;
  if (d === "more") return 1.7;
  return 1;
}

function buildInstances(width: number, height: number, density: Density) {
  const rand = mulberry32(Math.floor(width * 0.37 + height * 0.73 + 17));
  const area = width * height;
  const factor = densityFactor(density);
  const base = Math.floor(area / 6500);
  const count = Math.max(40, Math.min(420, Math.floor(base * factor)));
  // 2 center, 2 scale, 1 rot, 1 alpha, 1 tone
  const data = new Float32Array(count * 7);
  const alphaBoost = density === "less" ? 0.85 : density === "more" ? 1.1 : 1;
  for (let i = 0; i < count; i++) {
    const o = i * 7;
    const x = rand();
    const y = rand();
    const size = 6 + rand() * 28;
    const aspect = 0.55 + rand() * 0.9;
    data[o + 0] = x;
    data[o + 1] = y;
    data[o + 2] = size * aspect;
    data[o + 3] = size;
    data[o + 4] = rand() * Math.PI;
    data[o + 5] = (0.03 + rand() * 0.06) * alphaBoost;
    data[o + 6] = rand() > 0.62 ? 0.85 + rand() * 0.15 : rand() * 0.25;
  }
  return { data, count };
}

export function ProceduralBackground() {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
    });
    if (!gl) return;

    const program = makeProgram(gl);
    if (!program) return;

    const vao = gl.createVertexArray();
    if (!vao) return;
    gl.bindVertexArray(vao);

    // base quad
    const quad = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);
    const quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const instBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);

    const stride = 7 * 4;
    const setupAttr = (loc: number, size: number, offset: number) => {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
      gl.vertexAttribDivisor(loc, 1);
    };
    setupAttr(1, 2, 0);
    setupAttr(2, 2, 8);
    setupAttr(3, 1, 16);
    setupAttr(4, 1, 20);
    setupAttr(5, 1, 24);

    const uTime = gl.getUniformLocation(program, "u_time");
    const uResolution = gl.getUniformLocation(program, "u_resolution");

    const state: GLState = {
      gl,
      program,
      vao,
      uTime,
      uResolution,
      count: 0,
      raf: 0,
      ro: null as unknown as ResizeObserver,
    };

    let density = readDensity();

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth;
      const h = window.innerHeight;
      const pw = Math.max(1, Math.floor(w * dpr));
      const ph = Math.max(1, Math.floor(h * dpr));
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
        canvas.style.width = w + "px";
        canvas.style.height = h + "px";
        gl.viewport(0, 0, pw, ph);
      }
      if (density === "off") {
        state.count = 0;
        return;
      }
      const { data, count } = buildInstances(w, h, density);
      state.count = count;
      gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    };

    const draw = (t: number) => {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (state.count === 0) return;
      gl.useProgram(program);
      gl.bindVertexArray(vao);
      gl.uniform2f(uResolution, window.innerWidth, window.innerHeight);
      gl.uniform1f(uTime, reduced.matches ? 0 : t * 0.001);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, state.count);
    };

    const stop = () => {
      if (state.raf) window.cancelAnimationFrame(state.raf);
      state.raf = 0;
    };

    const loop = (t: number) => {
      draw(t);
      state.raf = window.requestAnimationFrame(loop);
    };

    const sync = () => {
      resize();
      draw(0);
      stop();
      if (!reduced.matches && density !== "off" && state.count > 0) {
        state.raf = window.requestAnimationFrame(loop);
      }
    };

    sync();

    const onResize = () => {
      resize();
      if (reduced.matches || density === "off") draw(0);
    };
    window.addEventListener("resize", onResize);

    const onMotionChange = () => {
      sync();
    };
    reduced.addEventListener("change", onMotionChange);

    const onDensity = (e: Event) => {
      const next = (e as CustomEvent).detail as Density;
      if (next === "off" || next === "less" || next === "normal" || next === "more") {
        density = next;
        sync();
      }
    };
    window.addEventListener("scholar:bg-density", onDensity as EventListener);

    return () => {
      window.removeEventListener("resize", onResize);
      reduced.removeEventListener("change", onMotionChange);
      window.removeEventListener("scholar:bg-density", onDensity as EventListener);
      stop();
      gl.deleteBuffer(quadBuf);
      gl.deleteBuffer(instBuf);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(program);
    };
  }, []);

  return <canvas ref={ref} className="procedural-bg" aria-hidden="true" />;
}
