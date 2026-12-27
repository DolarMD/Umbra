// Posprocesado único ultraligero en GPU (1 sola pasada PixiJS v8 WebGL):
// - Cuantización estricta a la rejilla de píxeles lógicos duros (unifica aro, ojos, presas, suelo y gusano colosal).
// - Caída de luz escalonada con tramado Bayer 4x4 DENTRO del aro (la frontera exterior del radio de vida sigue siendo exacta y dura).
// - Aberración cromática radial sutil SOLO en los bordes (0 en el centro).
// - Scanlines CRT muy sutiles + grano cinematográfico animado en la oscuridad.
// - Micro-glitch horizontal breve en impactos / embestidas del jefe.

import { Filter, GlProgram, UniformGroup } from 'pixi.js';

const POST_VERTEX = `
in vec2 aPosition;
out vec2 vTextureCoord;

uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform vec4 uOutputTexture;

vec4 filterVertexPosition( void )
{
    vec2 position = aPosition * uOutputFrame.zw + uOutputFrame.xy;
    position.x = position.x * (2.0 / uOutputTexture.x) - 1.0;
    position.y = position.y * (2.0 * uOutputTexture.z / uOutputTexture.y) - uOutputTexture.z;
    return vec4(position, 0.0, 1.0);
}

vec2 filterTextureCoord( void )
{
    return aPosition * (uOutputFrame.zw * uInputSize.zw);
}

void main(void)
{
    gl_Position = filterVertexPosition();
    vTextureCoord = filterTextureCoord();
}
`;

const POST_FRAGMENT = `
precision highp float;

in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform vec4 uInputSize;
uniform vec4 uInputClamp;
uniform vec4 uOutputFrame;

uniform float uTime;
uniform float uAbStrength;
uniform float uGlitch;
uniform float uScanAlpha;
uniform float uGrain;
uniform float uScreenH;
uniform float uVirtW;
uniform float uVirtH;
uniform float uInvert;
uniform float uWhiteout;

float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

void main() {
    vec2 scaleUv = uOutputFrame.zw * uInputSize.zw;
    vec2 uv = clamp(vTextureCoord / max(scaleUv, vec2(0.0001)), 0.0, 1.0);

    // 1. Cuantización estricta a la rejilla de píxeles lógicos duros del juego
    vec2 virtRes = max(vec2(uVirtW, uVirtH), vec2(64.0));
    vec2 pixCoord = floor(uv * virtRes);
    vec2 pixUv = (pixCoord + 0.5) / virtRes;

    vec2 fromCenter = pixUv - 0.5;
    float dist = length(fromCenter);
    vec2 dir = dist > 0.0001 ? fromCenter / dist : vec2(0.0);

    // Micro-glitch horizontal por bandas enteras de píxel en golpes/embestidas
    float gx = 0.0;
    if (uGlitch > 0.005) {
        float band = floor(pixCoord.y * 0.25);
        float n = hash12(vec2(band, floor(uTime * 28.0)));
        if (n > 0.72) {
            gx = floor((n - 0.86) * 14.0 * uGlitch) / virtRes.x;
        }
    }

    vec2 baseUv = (pixUv + vec2(gx, 0.0)) * scaleUv;

    // 2. Aberración cromática radial estilo Disfigure (nítida en el centro, marcada hacia afuera y en blancos)
    float caMask = smoothstep(0.07, 0.78, dist);
    float ca = uAbStrength * caMask;
    vec3 col;
    if (ca > 0.00035) {
        vec2 off = dir * ca * scaleUv;
        vec2 uvR = clamp(baseUv + off, uInputClamp.xy, uInputClamp.zw);
        vec2 uvG = clamp(baseUv, uInputClamp.xy, uInputClamp.zw);
        vec2 uvB = clamp(baseUv - off, uInputClamp.xy, uInputClamp.zw);
        col = vec3(
            texture(uTexture, uvR).r,
            texture(uTexture, uvG).g,
            texture(uTexture, uvB).b
        );
    } else {
        col = texture(uTexture, clamp(baseUv, uInputClamp.xy, uInputClamp.zw)).rgb;
    }

    // 3. Halo ligero (bloom simplificado de 4 lecturas) SOLO en elementos brillantes
    // Mantiene el suelo de piedra y los enemigos negros completamente nítidos en píxel duro.
    const vec3 LUMA = vec3(0.299, 0.587, 0.114);
    vec2 d = (scaleUv / virtRes) * 2.15;
    vec3 s0 = texture(uTexture, clamp(baseUv + vec2( d.x,  d.y), uInputClamp.xy, uInputClamp.zw)).rgb;
    vec3 s1 = texture(uTexture, clamp(baseUv + vec2(-d.x,  d.y), uInputClamp.xy, uInputClamp.zw)).rgb;
    vec3 s2 = texture(uTexture, clamp(baseUv + vec2( d.x, -d.y), uInputClamp.xy, uInputClamp.zw)).rgb;
    vec3 s3 = texture(uTexture, clamp(baseUv + vec2(-d.x, -d.y), uInputClamp.xy, uInputClamp.zw)).rgb;

    vec3 bloom =
        s0 * clamp((dot(s0, LUMA) - 0.60) * 2.78, 0.0, 1.0) +
        s1 * clamp((dot(s1, LUMA) - 0.60) * 2.78, 0.0, 1.0) +
        s2 * clamp((dot(s2, LUMA) - 0.60) * 2.78, 0.0, 1.0) +
        s3 * clamp((dot(s3, LUMA) - 0.60) * 2.78, 0.0, 1.0);

    // Tinte sutil cálido-frío en el halo hacia los bordes para igualar el brillo de lente sucia
    vec3 haloTint = mix(vec3(1.0), vec3(1.06, 0.98, 0.92), caMask * 0.55);
    col += bloom * haloTint * 0.167;

    float lum = dot(col, LUMA);

    // 4. Bandas horizontales suaves de compresión (más sutiles y orgánicas que scanlines negras duras)
    float fineBand = sin(pixCoord.y * 1.55) * uScanAlpha;
    float driftBand = sin(uv.y * 36.0 - uTime * 0.65) * 0.014;
    col *= (1.0 - fineBand - driftBand * (0.45 + 0.55 * (1.0 - lum)));

    // 5. Grano vivo + micro-estática RGB escasa en la oscuridad exterior (estilo vacío vivo de Disfigure)
    float gNoise = hash12(pixCoord + vec2(floor(uTime * 11.0) * 1.7, floor(uTime * 8.0) * 2.3));
    float grain = (gNoise - 0.5) * uGrain * (1.12 - lum * 0.72);
    col += grain;

    float darkMask = 1.0 - smoothstep(0.05, 0.22, lum);
    if (darkMask > 0.05) {
        vec2 speckCell = vec2(floor(pixCoord.x * 0.34), pixCoord.y);
        float tStep = floor(uTime * 8.0);
        float sp = hash12(speckCell + vec2(tStep * 3.1, tStep * 5.7));
        if (sp > 0.992) {
            float ch = hash12(speckCell + vec2(17.3, tStep * 1.9));
            vec3 rgbSpeck = ch < 0.33
                ? vec3(0.42, 0.14, 0.10)
                : (ch < 0.66 ? vec3(0.10, 0.36, 0.16) : vec3(0.12, 0.22, 0.44));
            col += rgbSpeck * darkMask * 0.48;
        }
    }

    // 6. Sin viñeta fija de pantalla: el único degradado radial vive pegado al radio real del aro de luz

    // Negativo instantáneo y destello blanco hueso para la secuencia del gusano gigante
    col = clamp(col, 0.0, 1.0);
    col = mix(col, vec3(1.0) - col, clamp(uInvert, 0.0, 1.0));
    col = mix(col, vec3(0.985, 0.975, 0.955), clamp(uWhiteout, 0.0, 1.0));

    finalColor = vec4(col, 1.0);
}
`;

export interface PostUniforms {
  uTime: number;
  uAbStrength: number;
  uGlitch: number;
  uScanAlpha: number;
  uGrain: number;
  uScreenH: number;
  uVirtW: number;
  uVirtH: number;
  uInvert: number;
  uWhiteout: number;
}

export class DisfigurePostFilter extends Filter {
  private readonly uniformsGroup: UniformGroup;

  constructor() {
    const uniformsGroup = new UniformGroup({
      uTime: { value: 0, type: 'f32' },
      uAbStrength: { value: 0.009, type: 'f32' },
      uGlitch: { value: 0, type: 'f32' },
      uScanAlpha: { value: 0.022, type: 'f32' },
      uGrain: { value: 0.042, type: 'f32' },
      uScreenH: { value: 640, type: 'f32' },
      uVirtW: { value: 256, type: 'f32' },
      uVirtH: { value: 256, type: 'f32' },
      uInvert: { value: 0, type: 'f32' },
      uWhiteout: { value: 0, type: 'f32' },
    });

    const glProgram = GlProgram.from({
      vertex: POST_VERTEX,
      fragment: POST_FRAGMENT,
      name: 'disfigure-post-filter',
    });

    super({
      glProgram,
      resources: {
        postUniforms: uniformsGroup,
      },
      antialias: 'off',
      padding: 0,
    });

    this.uniformsGroup = uniformsGroup;
  }

  update(
    time: number,
    abStrength: number,
    glitch: number,
    screenH: number,
    virtW: number,
    virtH: number,
    invert = 0,
    whiteout = 0
  ): void {
    const u = this.uniformsGroup.uniforms as unknown as PostUniforms;
    u.uTime = time;
    u.uAbStrength = abStrength;
    u.uGlitch = glitch;
    u.uScreenH = screenH;
    u.uVirtW = virtW;
    u.uVirtH = virtH;
    u.uInvert = invert;
    u.uWhiteout = whiteout;
  }
}
