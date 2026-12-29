// Realism layer for the 3D configurator: HDR sky, PCSS soft shadows, seat material maps, subsurface light,
// planar reflection, screen-space occlusion, volumetric sunlight and dust. Nothing is downloaded: every map is generated here.
import * as THREE from 'three';

const NOISE = `
float fxH(vec3 p){ p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float fxN(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(mix(fxH(i), fxH(i + vec3(1,0,0)), f.x), mix(fxH(i + vec3(0,1,0)), fxH(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(fxH(i + vec3(0,0,1)), fxH(i + vec3(1,0,1)), f.x), mix(fxH(i + vec3(0,1,1)), fxH(i + vec3(1,1,1)), f.x), f.y), f.z); }
float fxFbm(vec3 p){ float v = 0., a = .5; for (int i = 0; i < 5; i++){ v += a * fxN(p); p = p * 2.03 + 7.1; a *= .5; } return v; }
float fxIgn(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715)))); }`;

/* ---------- soft shadows: contact-hard, wider with distance from the blocker (PCSS). Call before anything compiles. ---------- */
const SHADOW_SPAN = 3.6, SHADOW_DEPTH = 10.5;   // metres covered by the sun's shadow camera (width, near to far)
export function installSoftShadows(phone) {
  const C = THREE.ShaderChunk, B = phone ? 8 : 10, P = phone ? 12 : 18;
  C.shadowmap_pars_fragment = C.shadowmap_pars_fragment
    .replace('vec2 texture2DDistribution', `
	vec2 fxDisk( int i, float n, float a ) { float r = sqrt( ( float( i ) + .5 ) / n ), t = float( i ) * 2.39996323 + a; return r * vec2( cos( t ), sin( t ) ); }
	float fxPCSS( sampler2D map, vec2 size, vec3 sc ) {
		vec3 dx = dFdx( sc ), dy = dFdy( sc );                       // slope of the receiving surface, so wide kernels do not shadow themselves
		float det = dx.x * dy.y - dx.y * dy.x;
		vec2 g = abs( det ) < 1e-12 ? vec2( 0. ) : vec2( dy.y * dx.z - dx.y * dy.z, dx.x * dy.z - dy.x * dx.z ) / det;
		g = clamp( g, -1.2, 1.2 );
		float a = 6.2831853 * fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( .06711056, .00583715 ) ) ) );
		float zb = 0., n = 0.;
		for ( int i = 0; i < ${B}; i ++ ) {
			vec2 o = fxDisk( i, ${B}., a ) * .016;
			float d = unpackRGBAToDepth( texture2D( map, sc.xy + o ) );
			if ( d < sc.z + dot( g, o ) - .0006 ) { zb += d; n += 1.; }
		}
		if ( n < .5 ) return 1.;
		float r = clamp( ( sc.z - zb / n ) * ${(SHADOW_DEPTH * 0.05 / SHADOW_SPAN).toFixed(4)}, 1.3 / size.x, .02 ), lit = 0.;
		for ( int i = 0; i < ${P}; i ++ ) { vec2 o = fxDisk( i, ${P}., a ) * r; lit += texture2DCompare( map, sc.xy + o, sc.z + dot( g, o ) ); }
		return lit / ${P}.;
	}
	vec2 texture2DDistribution`)
    .replace('#elif defined( SHADOWMAP_TYPE_PCF_SOFT )', `#elif defined( SHADOWMAP_TYPE_PCF_SOFT ) && ! defined( FX_PLAIN_SHADOW )
			shadow = fxPCSS( shadowMap, shadowMapSize, shadowCoord.xyz );
		#elif defined( SHADOWMAP_TYPE_PCF_SOFT )`);
}

/* ---------- HDR sky: scattering gradient, lit clouds, a sun far brighter than white, and sand bounce from below ---------- */
export function makeHdrSky(sunDir, { env = false } = {}) {
  const m = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false, defines: env ? { ENV: 1 } : {},
    uniforms: { uSun: { value: sunDir.clone() }, uT: { value: 0 } },
    vertexShader: `varying vec3 vD; void main(){ vD = position; vec4 p = projectionMatrix * vec4(mat3(modelViewMatrix) * position, 1.); gl_Position = p.xyww; }`,
    fragmentShader: `varying vec3 vD; uniform vec3 uSun; uniform float uT; ${NOISE}
void main(){
  vec3 d = normalize(vD); float y = d.y, mu = dot(d, uSun);
  vec3 zenith = vec3(.13, .28, .56), mid = vec3(.42, .6, .82), haze = vec3(.93, .8, .63);
  float h = max(y, 0.);
  vec3 c = mix(mid, zenith, 1. - exp(-h * 2.6));
  c = mix(c, haze, exp(-h * 9.));
  c += vec3(1., .72, .42) * (.42 * pow(max(mu, 0.), 6.) + 1.1 * pow(max(mu, 0.), 60.));
  float k = smoothstep(.015, .16, y);
  if (k > 0.) {                                                  // high thin clouds, projected on a flat layer
    vec2 q = d.xz / (y + .14); vec3 p = vec3(q * vec2(.9, 1.7), uT * .006);
    float warp = fxN(p * .8), a = fxFbm(p * 1.25 + warp), b = fxFbm(p * 1.25 + warp + uSun * .22);
    float cov = smoothstep(.5, .82, a) * k;
    float lit = clamp(.62 + (a - b) * 3.2, .25, 1.25);
    vec3 cc = mix(vec3(.56, .6, .7), vec3(1.5, 1.32, 1.1), lit) * (1. + 1.6 * pow(max(mu, 0.), 10.));
    c = mix(c, cc, cov * .85);
  }
  if (y < 0.) c = mix(haze, vec3(.5, .34, .19), smoothstep(0., -.12, y));
#ifdef ENV
  c += vec3(1., .85, .62) * 14. * smoothstep(.985, .998, mu);    // softened sun for highlights; the direct light does the rest
#else
  c += vec3(1., .88, .7) * 60. * smoothstep(.99985, .99995, mu);
#endif
  gl_FragColor = vec4(c, 1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
  const s = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), m);
  s.frustumCulled = false; s.renderOrder = 5;                    // after the opaque scene, so only open sky is shaded
  return s;
}

/* ---------- seat cover maps from one height field: normal map + packed occlusion (R) and roughness (G) ---------- */
export function gripMaps(cell, cells, sharp, { depth, rough, size }) {
  const n = size, H = new Float32Array(n * n), hash = (x, y) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
  const noise = (u, v, f) => {                                    // tileable value noise
    const x = u * f, y = v * f, i = Math.floor(x), j = Math.floor(y); let a = x - i, b = y - j; a = a * a * (3 - 2 * a); b = b * b * (3 - 2 * b);
    const g = (p, q) => hash((p % f + f) % f + f, (q % f + f) % f);
    return (g(i, j) * (1 - a) + g(i + 1, j) * a) * (1 - b) + (g(i, j + 1) * (1 - a) + g(i + 1, j + 1) * a) * b;
  };
  const nor = new Uint8Array(n * n * 4), orm = new Uint8Array(n * n * 4);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const u = (i + 0.5) / n, v = (j + 0.5) / n, cu = u * cells, cv = v * cells;
    const d = Math.max(0, 1 - (Math.abs(cu % 1 - 0.5) + Math.abs(cv % 1 - 0.5)) * 2);
    const vary = 0.88 + 0.12 * hash(Math.floor(cu) + 3, Math.floor(cv) + 9);
    H[j * n + i] = Math.pow(d, sharp) * vary + 0.05 * noise(u, v, 64) + 0.035 * noise(u, v, 128);
  }
  const at = (i, j) => H[((j + n) % n) * n + (i + n) % n], px = cell * cells / n;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = (j * n + i) * 4, h = at(i, j);
    let x = -(at(i + 1, j) - at(i - 1, j)) * depth / (2 * px), y = -(at(i, j + 1) - at(i, j - 1)) * depth / (2 * px);
    const l = Math.hypot(x, y, 1); nor[k] = (x / l * 0.5 + 0.5) * 255; nor[k + 1] = (y / l * 0.5 + 0.5) * 255; nor[k + 2] = (1 / l * 0.5 + 0.5) * 255; nor[k + 3] = 255;
    orm[k] = 255 * Math.min(1, 0.45 + 0.75 * h);                  // valleys see less sky
    orm[k + 1] = 255 * Math.min(1, Math.max(0, rough + 0.2 * (1 - h) - 0.12 * h + 0.14 * (noise(u01(i, n), u01(j, n), 16) - 0.5)));   // tips rubbed smoother
    orm[k + 3] = 255;
  }
  const tex = a => { const t = new THREE.DataTexture(a, n, n); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.setScalar(1 / (cell * cells));
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true; return t; };
  return { normal: tex(nor), orm: tex(orm) };
}
const u01 = (i, n) => (i + 0.5) / n;

const VARY_V = `
{ vec4 fxw = vec4( transformed, 1. );
#ifdef USE_INSTANCING
  fxw = instanceMatrix * fxw;
#endif
  vFxW = ( modelMatrix * fxw ).xyz; }`;
const addWorld = sh => {
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vFxW;').replace('#include <project_vertex>', '#include <project_vertex>' + VARY_V);
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vFxW;' + NOISE);
};

/* ---------- subsurface light: the shadow map tells how much material the sun crossed; thin, back-lit edges glow in their own color ---------- */
export function addSubsurface(sh) {
  addWorld(sh);
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <color_fragment>', '#include <color_fragment>\nfloat fxAmt = 1.;')
    .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
{ float n1 = fxFbm( vFxW * 38. ); diffuseColor.rgb *= .95 + .1 * n1; roughnessFactor = clamp( roughnessFactor * ( .86 + .3 * n1 ), .05, 1. ); }`)
    .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
#if NUM_DIR_LIGHTS > 0
{ vec3 L = directionalLights[ 0 ].direction; float ndl = dot( normal, L );
  float wrap = max( 0., ( ndl + .45 ) / 2.1 ) - max( 0., ndl ) / 2.1, T = 1.;
  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
  { vec3 s = vDirectionalShadowCoord[ 0 ].xyz; float a = 6.2831853 * fxIgn( gl_FragCoord.xy ); T = 0.;
    for ( int i = 0; i < 5; i ++ ) { float z = unpackRGBAToDepth( texture2D( directionalShadowMap[ 0 ], s.xy + fxDisk( i, 5., a ) * .0024 ) );
      T += exp( - max( 0., ( s.z - z ) * ${SHADOW_DEPTH.toFixed(1)} - .004 ) / .011 ); } T *= .2; }
  #endif
  vec3 tint = pow( max( diffuseColor.rgb, vec3( .002 ) ), vec3( .8 ) );
  float back = pow( clamp( dot( geometryViewDir, - normalize( L + normal * .35 ) ), 0., 1. ), 3. );
  reflectedLight.directDiffuse += tint * directionalLights[ 0 ].color * RECIPROCAL_PI * T * ( max( wrap, 0. ) * .8 + back * .55 ); }
#endif`);
}

/* the seat's grip maps are projected per triangle (from above or from the side), so the pattern never smears where the seat curves over */
export function projectGrip(sh) {
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <uv_pars_fragment>', `#include <uv_pars_fragment>
uniform float uTile; vec2 fxUv;
#define vNormalMapUv fxUv
#define vRoughnessMapUv fxUv
#define vAoMapUv fxUv`)
    .replace('void main() {', `void main() {
  { vec3 g = normalize( cross( dFdx( vFxW ), dFdy( vFxW ) ) ); fxUv = uTile * ( abs( g.y ) > .55 ? vFxW.zx : vFxW.zy ); }`);
}

/* ---------- the bike's own materials: procedural micro-surface, uneven gloss and a little dust low down ---------- */
export function weatherMaterial(m, groundY) {
  if (!m.isMeshStandardMaterial || m.userData.fx) return;
  m.userData.fx = true;
  m.onBeforeCompile = sh => {
    sh.uniforms.uGY = groundY; addWorld(sh);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uGY;')
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
float fxG = fxN( vFxW * 420. ), fxB = fxFbm( vFxW * 9. );
roughnessFactor = clamp( roughnessFactor * ( .78 + .34 * fxB ) + .05 * fxG, .06, 1. );
{ float dust = smoothstep( .75, .0, vFxW.y - uGY ) * smoothstep( .42, .72, fxB + .12 * fxG ) * .16;
  diffuseColor.rgb = mix( diffuseColor.rgb, vec3( .56, .37, .2 ), dust ); metalnessFactor *= 1. - dust; roughnessFactor = mix( roughnessFactor, .95, dust ); }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{ vec3 px = dFdx( vViewPosition ), py = dFdy( vViewPosition ); vec3 r1 = cross( py, normal ), r2 = cross( normal, px );   // grain as relief
  float det = dot( px, r1 ), h = fxG * .00006 * exp( - length( vViewPosition ) * .6 );
  vec3 g = sign( det ) * ( dFdx( h ) * r1 + dFdy( h ) * r2 ); if ( abs( det ) > 1e-14 ) normal = normalize( abs( det ) * normal + g ); }`);
  };
  m.customProgramCacheKey = () => 'fx-weather';
  m.needsUpdate = true;
}

/* ---------- everything that draws: polished turntable with planar reflection, dust, and the light/occlusion passes ---------- */
export function createFX({ renderer, scene, camera, sun, sunDir, phone, reduced, hideInMirror }) {
  const fx = { quality: 0, turntable: null, time: 0 };
  const ok = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
  const HF = { type: THREE.HalfFloatType };

  /* turntable */
  const mirror = new THREE.WebGLRenderTarget(4, 4, { ...HF, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, samples: 0 });
  const U = { uRefl: { value: mirror.texture }, uReflM: { value: new THREE.Matrix4() }, uOn: { value: 0 }, uR: { value: 1.7 } };
  const top = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.8, metalness: 0 });
  top.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, U); addWorld(sh);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform mat4 uReflM; varying vec4 vRef; varying vec3 vOb;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvRef = uReflM * modelMatrix * vec4( transformed, 1. ); vOb = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uRefl; uniform float uOn, uR; varying vec4 vRef; varying vec3 vOb; float fxGloss, fxDust;')
      .replace('#include <color_fragment>', `#include <color_fragment>
{ float r = length( vOb.xz ) / uR, a = fxFbm( vFxW * 5. ), b = fxFbm( vFxW * 46. ), c = fxH( floor( vFxW * 900. ) );
  vec3 stone = mix( vec3( .125, .115, .103 ), vec3( .165, .15, .132 ), a ) * ( .86 + .28 * b ) * ( .93 + .14 * c );
  fxDust = clamp( smoothstep( .92, 1.03, r + .1 * ( a - .5 ) + .1 * ( b - .5 ) ) * .9, 0., 1. );   // sand blown over the rim
  diffuseColor.rgb = mix( stone, vec3( .62, .42, .24 ) * ( .8 + .4 * b ), fxDust );
  fxGloss = ( 1. - fxDust ) * ( .8 + .25 * b ); }`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix( .62, .95, fxDust );')
      .replace('#include <opaque_fragment>', `
{ vec3 V = normalize( vViewPosition ); float f = .07 + .5 * pow( 1. - clamp( dot( normal, V ), 0., 1. ), 3. );
  vec2 uv = vRef.xy / vRef.w; float a = 6.2831853 * fxIgn( gl_FragCoord.xy ); vec3 s = vec3( 0. );
  vec2 wob = ( vec2( fxN( vFxW * 30. ), fxN( vFxW * 30. + 9. ) ) - .5 ) * .006;
  for ( int i = 0; i < 6; i ++ ) { float t = float( i ) * 2.399963 + a; s += min( textureLod( uRefl, uv + wob + sqrt( ( float( i ) + .5 ) / 6. ) * .0055 * vec2( cos( t ), sin( t ) ), 1.2 ).rgb, vec3( 6. ) ); }
  s = mix( s, vec3( dot( s, vec3( .3, .59, .11 ) ) ) * vec3( 1.03, 1., .95 ), .62 );      // polished stone, not water: mute the blue of the sky
  outgoingLight = outgoingLight * ( 1. - f * fxGloss * uOn ) + s / 6. * f * fxGloss * uOn; }
#include <opaque_fragment>`);
  };
  const side = new THREE.MeshStandardMaterial({ color: '#3a332b', roughness: 0.85 });
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(1, 1.012, 1, 128, 1), [side, top, side]); disc.receiveShadow = true;
  scene.add(disc); fx.turntable = disc;
  let planeY = 0;
  fx.place = (y, length) => { const R = length * 0.66; planeY = y; disc.scale.set(R, 0.06, R); disc.position.y = y - 0.03; U.uR.value = 1; fx.center.set(0, y + length * 0.25, 0); fx.radius = length * 0.95; };
  fx.center = new THREE.Vector3(0, 0.5, 0); fx.radius = 2.3;

  const vcam = new THREE.PerspectiveCamera(), v1 = new THREE.Vector3(), v2 = new THREE.Vector3();
  const FLIP = new THREE.Matrix4().makeScale(1, -1, 1), BIAS = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
  function drawMirror() {
    if (camera.position.y <= planeY + 0.01) { U.uOn.value = 0; return; }
    U.uOn.value = 1; camera.updateMatrixWorld();
    v1.setFromMatrixPosition(camera.matrixWorld); v1.y = 2 * planeY - v1.y;
    camera.getWorldDirection(v2); v2.y = -v2.y;
    vcam.position.copy(v1); vcam.up.set(0, 1, 0).applyQuaternion(camera.quaternion); vcam.up.y = -vcam.up.y;
    vcam.lookAt(v2.add(v1)); vcam.near = camera.near; vcam.far = camera.far; vcam.updateMatrixWorld(); vcam.projectionMatrix.copy(camera.projectionMatrix); vcam.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    U.uReflM.value.copy(BIAS).multiply(vcam.projectionMatrix).multiply(vcam.matrixWorldInverse);
    const hid = [disc, dust, ...hideInMirror].filter(o => o.visible); hid.forEach(o => o.visible = false);
    renderer.setRenderTarget(mirror); renderer.render(scene, vcam); renderer.setRenderTarget(null);
    hid.forEach(o => o.visible = true);
  }

  /* dust in the air */
  const N = phone ? 160 : 560, pos = new Float32Array(N * 3), rnd = new Float32Array(N);
  for (let i = 0; i < N; i++) { pos.set([Math.random(), Math.random(), Math.random()], i * 3); rnd[i] = Math.random(); }
  const dg = new THREE.BufferGeometry(); dg.setAttribute('position', new THREE.BufferAttribute(pos, 3)); dg.setAttribute('r', new THREE.BufferAttribute(rnd, 1));
  const dustU = { uT: { value: 0 }, uH: { value: 800 }, uC: { value: fx.center }, uSun: { value: sunDir } };
  const dust = new THREE.Points(dg, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: dustU,
    vertexShader: `attribute float r; uniform float uT, uH; uniform vec3 uC, uSun; varying float vA;
void main(){ vec3 box = vec3(5.2, 1.9, 5.2);
  vec3 p = fract(position + vec3(uT * (.012 + .01 * r), -uT * .004 * r, uT * .008)) - .5;
  float fade = smoothstep(.5, .36, abs(p.x)) * smoothstep(.5, .36, abs(p.y)) * smoothstep(.5, .36, abs(p.z));
  p = p * box + uC + .05 * vec3(sin(uT * .7 + r * 40.), sin(uT * .5 + r * 70.), cos(uT * .6 + r * 20.));
  vec4 mv = viewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * mv;
  float mu = max(dot(normalize(p - cameraPosition), uSun), 0.);
  gl_PointSize = clamp((.003 + .007 * r * r) * uH * projectionMatrix[1][1] * .5 / -mv.z, 1., 14.);
  vA = fade * smoothstep(.25, .8, -mv.z) * (.34 + 1.6 * pow(mu, 3.)) * (.5 + .5 * sin(uT * (.5 + r) + r * 50.) * .6); }`,
    fragmentShader: `varying float vA; void main(){ float d = length(gl_PointCoord - .5) * 2.; gl_FragColor = vec4(vec3(1., .84, .6) * vA * smoothstep(1., .1, d), 1.); }` }));
  dust.frustumCulled = false; dust.renderOrder = 6; scene.add(dust);

  /* screen passes */
  const quad = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)));
  quad.frustumCulled = false; const qs = new THREE.Scene(); qs.add(quad); const qc = new THREE.Camera();
  const VS = 'varying vec2 vUv; void main(){ vUv = position.xy * .5 + .5; gl_Position = vec4(position.xy, 0., 1.); }';
  const main = new THREE.WebGLRenderTarget(4, 4, { ...HF, samples: 4, depthTexture: new THREE.DepthTexture(4, 4) });
  const mk = () => new THREE.WebGLRenderTarget(4, 4, { ...HF, depthBuffer: false }), A = mk(), Bt = mk();
  const S = { tD: { value: main.depthTexture }, tS: { value: null }, uPI: { value: camera.projectionMatrixInverse }, uP: { value: camera.projectionMatrix }, uCW: { value: camera.matrixWorld },
    uSM: { value: sun.shadow.matrix }, uSun: { value: sunDir }, uC: { value: fx.center }, uRad: { value: 2.3 }, uGY: { value: 0 }, uT: { value: 0 }, uPx: { value: new THREE.Vector2() } };
  const pass = (fragmentShader, uniforms, defines = {}) => new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader, uniforms, defines, depthTest: false, depthWrite: false });
  // half resolution: r = occlusion, g = sunlight scattered by dust along the view ray (0 where the bike shades the air), b = depth, a = air length
  const light = pass(`varying vec2 vUv; uniform sampler2D tD, tS; uniform mat4 uPI, uP, uCW, uSM; uniform vec3 uSun, uC; uniform float uRad, uGY, uT; uniform vec2 uPx;
#include <packing>
${NOISE}
vec3 vp(vec2 uv){ vec4 p = uPI * vec4(vec3(uv, texture2D(tD, uv).x) * 2. - 1., 1.); return p.xyz / p.w; }
void main(){
  vec3 p = vp(vUv); float z = -p.z, j = fxIgn(gl_FragCoord.xy), ao = 1.;
  if (z < 14.) {
    vec3 r = vp(vUv + vec2(uPx.x, 0.)) - p, l = p - vp(vUv - vec2(uPx.x, 0.)), t = vp(vUv + vec2(0., uPx.y)) - p, b = p - vp(vUv - vec2(0., uPx.y));
    vec3 n = normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(t.z) < abs(b.z) ? t : b));
    float R = .16, o = 0.; vec2 s = vec2(uP[0][0], uP[1][1]) * .5 * R / z; s = min(s, vec2(.16));
    for (int i = 0; i < AO_N; i++) {
      float k = (float(i) + j) / float(AO_N), a = float(i) * 2.39996 + j * 6.2831853;
      vec3 v = vp(vUv + vec2(cos(a), sin(a)) * k * s) - p; float d2 = dot(v, v);
      o += max(0., dot(v, n) - .004 - z * .0015) / (d2 + .0006) * max(0., 1. - d2 / (R * R)) * R;
    }
    ao = clamp(1. - o * 1.15 / float(AO_N), 0., 1.); ao = mix(ao, 1., smoothstep(9., 14., z));
  }
  // sunlight through the dusty air inside a ball around the bike
  vec3 ro = uCW[3].xyz, rd = mat3(uCW) * p; float far = length(rd); rd /= far;
  vec3 oc = ro - uC; float hb = dot(oc, rd), q = hb * hb - dot(oc, oc) + uRad * uRad, sc = 0., len = 0.;
  if (q > 0.) { q = sqrt(q); float t0 = max(0., -hb - q), t1 = min(far, -hb + q); len = max(0., t1 - t0);
    if (len > 0.) { float dt = len / float(VOL_N);
      for (int i = 0; i < VOL_N; i++) { vec3 w = ro + rd * (t0 + (float(i) + j) * dt); vec4 c = uSM * vec4(w, 1.); c.xyz /= c.w;
        float lit = 1.; if (all(greaterThan(c.xy, vec2(0.))) && all(lessThan(c.xy, vec2(1.))) && c.z < 1.) lit = step(c.z - .001, unpackRGBAToDepth(texture2D(tS, c.xy)));
        float dn = exp(-max(0., w.y - uGY) * 1.1) * (.45 + 1.1 * fxN(w * 2.4 + vec3(-uT * .12, 0., -uT * .07))) * smoothstep(1., .6, length(w - uC) / uRad);
        sc += lit * dn * dt; } } }
  float mu = dot(rd, uSun), g = .62; float ph = .1 + .6 * (1. - g * g) / pow(1. + g * g - 2. * g * mu, 1.5);
  gl_FragColor = vec4(ao, sc * ph, min(z, 60.), 1.); }`, S, { AO_N: phone ? 8 : 12, VOL_N: phone ? 9 : 14 });
  const BU = { t: { value: A.texture }, uD: { value: new THREE.Vector2() } };
  const blur = pass(`varying vec2 vUv; uniform sampler2D t; uniform vec2 uD; void main(){ vec4 c = texture2D(t, vUv), s = c; float w = 1.;
  for (int i = -3; i <= 3; i++) { if (i == 0) continue; vec4 q = texture2D(t, vUv + uD * float(i)); float k = exp(-float(i * i) * .12) * max(0., 1. - abs(q.b - c.b) / (.02 + c.b * .025)); s.rg += q.rg * k; w += k; }
  gl_FragColor = vec4(s.rg / w, c.b, 1.); }`, BU);
  const CU = { tC: { value: main.texture }, tD: S.tD, tL: { value: Bt.texture }, uPI: S.uPI, uPx: { value: new THREE.Vector2() } };
  const comp = pass(`varying vec2 vUv; uniform sampler2D tC, tD, tL; uniform mat4 uPI; uniform vec2 uPx;
void main(){ vec3 c = texture2D(tC, vUv).rgb; vec4 p = uPI * vec4(vec3(vUv, texture2D(tD, vUv).x) * 2. - 1., 1.); float z = min(-p.z / p.w, 60.);
  vec2 l = vec2(0.); float w = 1e-4;                             // depth-aware upsample keeps edges clean
  for (int i = 0; i < 4; i++) { vec4 q = texture2D(tL, vUv + (vec2(i & 1, i >> 1) - .5) * uPx); float k = 1. / (.004 + abs(q.b - z)); l += q.rg * k; w += k; } l /= w;
  float lum = dot(c, vec3(.3, .6, .1)); c *= mix(l.x, 1., clamp(lum * .28, 0., .5));   // occlusion darkens shade more than sunlit faces
  c += vec3(1., .92, .82) * l.y * HAZE;
  gl_FragColor = vec4(c, 1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor.rgb += (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) - .5) / 255.; }`, CU, { HAZE: '.13' });
  comp.toneMapped = true;
  const run = (m, target) => { quad.material = m; renderer.setRenderTarget(target); renderer.render(qs, qc); };

  const sz = new THREE.Vector2();
  fx.resize = () => {
    renderer.getDrawingBufferSize(sz); if (main.width === sz.x && main.height === sz.y) return;
    main.setSize(sz.x, sz.y); const hw = Math.ceil(sz.x / 2), hh = Math.ceil(sz.y / 2); A.setSize(hw, hh); Bt.setSize(hw, hh);
    const k = phone ? 0.4 : 0.5; mirror.setSize(Math.ceil(sz.x * k), Math.ceil(sz.y * k));
    S.uPx.value.set(1 / hw, 1 / hh); CU.uPx.value.set(1 / hw, 1 / hh); dustU.uH.value = sz.y;
  };
  fx.draw = () => {
    fx.resize();
    const t = reduced.matches ? 0 : fx.time; dustU.uT.value = S.uT.value = t; if (fx.sky) fx.sky.material.uniforms.uT.value = t;
    if (fx.quality === 0 || (!sun.shadow.map && !renderer.shadowMap.needsUpdate)) { U.uOn.value = 0; renderer.setRenderTarget(null); renderer.render(scene, camera); return; }
    if (!sun.shadow.map || renderer.shadowMap.needsUpdate) sun.shadow.updateMatrices(sun);
    drawMirror();
    renderer.setRenderTarget(main); renderer.render(scene, camera);
    S.tS.value = sun.shadow.map.texture; S.uGY.value = planeY; S.uRad.value = fx.radius;
    run(light, A); BU.t.value = A.texture; BU.uD.value.set(1 / A.width, 0); run(blur, Bt);
    BU.t.value = Bt.texture; BU.uD.value.set(0, 1 / A.height); run(blur, A);
    CU.tL.value = A.texture; run(comp, null);
  };
  /* slow devices step down on their own: full, then lighter resolution, then the plain renderer */
  fx.quality = ok ? 2 : 0; fx.scale = 1; let acc = 0, n = 0, bad = 0;
  fx.ratio = (w, h) => Math.min(devicePixelRatio, phone ? 1.75 : 2, Math.max(1, Math.sqrt((fx.quality ? 1.5e6 : 3e6) / (w * h)))) * fx.scale;   // cap the pixel count: big retina windows stay smooth
  fx.pace = ms => {
    if (ms > 250 || !fx.quality) return; acc += ms; if (++n < 24) return;
    const avg = acc / n; acc = n = 0; bad = avg > 28 ? bad + 1 : 0; if (bad < 2) return; bad = 0;
    if (fx.scale > 0.7) fx.scale *= 0.84; else { fx.quality = 0; fx.scale = 1; }
    fx.onPace?.();
  };
  return fx;
}
