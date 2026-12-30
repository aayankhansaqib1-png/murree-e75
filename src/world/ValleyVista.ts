import * as THREE from 'three';
import { GOLDEN_SUN_DIR } from '../graphics/ProceduralEnv';

interface HorizonSector {
  group: THREE.Group;
  localSphere: THREE.Sphere;
  worldSphere: THREE.Sphere;
}

/**
 * Spatialized Forested Murree / Margalla Mountain Ridges (8 Angular Sectors — Forward-Only Culled!):
 *  - Splits both mid-distance forested Murree ridges AND instanced pine silhouettes into 8 independent
 *    45-degree angular sectors with precomputed bounding spheres so sectors behind the camera are
 *    100% culled every frame (`visible = false`), slashing GPU draw calls and triangle counts!
 *  - Sized safely inside `camera.far` (desktop 700 m / mobile 450 m) blending smoothly into warm golden-hour fog.
 */
export class ValleyVista {
  public readonly group = new THREE.Group();
  private readonly skylineRing = new THREE.Group();
  private readonly sectors: HorizonSector[] = [];

  // Zero-GC culling scratch objects
  private readonly camPos = new THREE.Vector3();
  private readonly camForward = new THREE.Vector3();
  private readonly toSector = new THREE.Vector3();
  private readonly projScreen = new THREE.Matrix4();
  private readonly frustum = new THREE.Frustum();

  constructor(isMobile = false) {
    this.group.name = 'E75_MurreeForestedRidgesVista';
    this.buildSpatializedMurreeSectors(isMobile);
    this.group.add(this.skylineRing);
  }

  private hash2(x: number, y: number): number {
    const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
    return s - Math.floor(s);
  }

  private noise2(x: number, y: number): number {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const a = this.hash2(ix, iy);
    const b = this.hash2(ix + 1, iy);
    const c = this.hash2(ix, iy + 1);
    const d = this.hash2(ix + 1, iy + 1);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  }

  private ridgedFbm(x: number, y: number): number {
    let sum = 0;
    let amp = 0.52;
    let freq = 1.0;
    for (let o = 0; o < 4; o++) {
      const n = this.noise2(x * freq, y * freq);
      const ridge = 1.0 - Math.abs(n * 2.0 - 1.0);
      sum += ridge * ridge * amp;
      freq *= 2.08;
      amp *= 0.48;
    }
    return sum;
  }

  private buildPineSilhouetteGeometry(): THREE.BufferGeometry {
    const tiers = [
      { rBot: 4.4, rTop: 0.9, h: 8.5, yBase: 1.5 },
      { rBot: 3.4, rTop: 0.7, h: 7.5, yBase: 6.5 },
      { rBot: 2.3, rTop: 0.12, h: 7.0, yBase: 11.2 },
    ];
    const positions: number[] = [];
    const normals: number[] = [];
    const indices: number[] = [];
    const segs = 5;
    let vOffset = 0;

    for (const t of tiers) {
      for (let i = 0; i <= segs; i++) {
        const ang = (i / segs) * Math.PI * 2;
        const cos = Math.cos(ang);
        const sin = Math.sin(ang);
        positions.push(cos * t.rBot, t.yBase, sin * t.rBot);
        normals.push(cos * 0.88, 0.47, sin * 0.88);
        positions.push(cos * t.rTop, t.yBase + t.h, sin * t.rTop);
        normals.push(cos * 0.82, 0.57, sin * 0.82);
      }
      for (let i = 0; i < segs; i++) {
        const a = vOffset + i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, c, d, a, d, b);
      }
      vOffset += (segs + 1) * 2;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setIndex(indices);
    return geo;
  }

  private buildSpatializedMurreeSectors(isMobile: boolean): void {
    const colForestDark = new THREE.Color(0x1f3626);
    const colForestRich = new THREE.Color(0x2b4730);
    const colMossRock = new THREE.Color(0x3d4a3a);
    const colSlateRock = new THREE.Color(0x4e4a47);
    const colSunsetCrest = new THREE.Color(0x7c5f4e);
    const colMistHaze = new THREE.Color(0x886b80);

    const ridgeMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.22,
      fog: true,
      side: THREE.DoubleSide,
    });

    const pineGeo = this.buildPineSilhouetteGeometry();
    const pineMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x1e3a27),
      roughness: 0.92,
      metalness: 0.0,
      envMapIntensity: 0.25,
      fog: true,
    });

    pineMat.onBeforeCompile = (shader) => {
      shader.uniforms.uSunDir = { value: GOLDEN_SUN_DIR.clone() };
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          varying vec3 vRidgePineWPos;
          varying vec3 vRidgePineWNrm;
          varying float vRidgePineH;
          `
        )
        .replace(
          '#include <worldpos_vertex>',
          /* glsl */ `
          #include <worldpos_vertex>
          vec4 rpLocal = vec4(transformed, 1.0);
          vec3 rpNrm = objectNormal;
          #ifdef USE_INSTANCING
            rpLocal = instanceMatrix * rpLocal;
            rpNrm = mat3(instanceMatrix) * rpNrm;
          #endif
          vRidgePineWPos = (modelMatrix * rpLocal).xyz;
          vRidgePineWNrm = normalize(mat3(modelMatrix) * rpNrm);
          vRidgePineH = smoothstep(2.0, 16.0, transformed.y);
          `
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform vec3 uSunDir;
          varying vec3 vRidgePineWPos;
          varying vec3 vRidgePineWNrm;
          varying float vRidgePineH;
          `
        )
        .replace(
          '#include <dithering_fragment>',
          /* glsl */ `
          vec3 vDir = normalize(cameraPosition - vRidgePineWPos);
          vec3 nW = normalize(vRidgePineWNrm);
          float fresnel = pow(1.0 - max(0.0, dot(vDir, nW)), 2.6);
          float sunSide = smoothstep(-0.25, 0.75, dot(nW, normalize(uSunDir))) * 0.65 + 0.35;
          vec3 peachGold = vec3(0.95, 0.62, 0.36);
          gl_FragColor.rgb += peachGold * fresnel * sunSide * (0.3 + 0.7 * vRidgePineH) * 0.28;
          #include <dithering_fragment>
          `
        );
    };
    pineMat.customProgramCacheKey = () => 'e75-murree-sector-pines-v7';

    // Fit cleanly inside camera.far (mobile: 450 m, desktop: 700 m) widened proportionally for MAP_SCALE
    const sectorCount = 8;
    const innerR = isMobile ? 285 : 430;
    const outerR = isMobile ? 415 : 640;
    const peakHeight = isMobile ? 115 : 175;
    const baseY = -36;
    const segsPerSector = isMobile ? 10 : 14;
    const depthSegs = 5;

    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();
    const tmpCol = new THREE.Color();
    const tmpN = new THREE.Vector3();

    for (let s = 0; s < sectorCount; s++) {
      const sectorGroup = new THREE.Group();
      sectorGroup.name = `MurreeHorizonSector_${s}`;

      const thetaStart = (s / sectorCount) * Math.PI * 2;
      const thetaEnd = ((s + 1) / sectorCount) * Math.PI * 2;
      const stride = segsPerSector + 1;
      const vertCount = (depthSegs + 1) * stride;
      const positions = new Float32Array(vertCount * 3);
      const colors = new Float32Array(vertCount * 3);
      const indices: number[] = [];

      for (let iz = 0; iz <= depthSegs; iz++) {
        const vz = iz / depthSegs;
        const r = THREE.MathUtils.lerp(innerR, outerR, vz);
        const arch = Math.sin(Math.pow(vz, 0.85) * Math.PI);

        for (let ix = 0; ix <= segsPerSector; ix++) {
          const ux = ix / segsPerSector;
          const theta = THREE.MathUtils.lerp(thetaStart, thetaEnd, ux);
          const cosT = Math.cos(theta);
          const sinT = Math.sin(theta);

          const hNoise = this.ridgedFbm(cosT * 2.6 + 4.3 + vz * 1.15, sinT * 2.6 - 2.6 + vz * 1.15);
          const subRidge = this.noise2(cosT * 6.5 + 1.4, sinT * 6.5 - 1.4) * 0.24;
          const elevFrac = THREE.MathUtils.clamp(hNoise * 0.82 + subRidge, 0.12, 1.0);

          const y = vz === 0 ? baseY - 95 : baseY - 30 + arch * (24 + elevFrac * peakHeight);
          const vIdx = iz * stride + ix;
          positions[vIdx * 3] = cosT * r;
          positions[vIdx * 3 + 1] = y;
          positions[vIdx * 3 + 2] = sinT * r;
        }
      }

      for (let iz = 0; iz < depthSegs; iz++) {
        for (let ix = 0; ix < segsPerSector; ix++) {
          const a = iz * stride + ix;
          const b = a + 1;
          const c = a + stride;
          const d = c + 1;
          indices.push(a, c, d, a, d, b);
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();

      const normAttr = geo.getAttribute('normal');
      const pineAnchors: { x: number; y: number; z: number; scale: number; yaw: number }[] = [];

      for (let iz = 0; iz <= depthSegs; iz++) {
        for (let ix = 0; ix <= segsPerSector; ix++) {
          const vIdx = iz * stride + ix;
          const x = positions[vIdx * 3];
          const y = positions[vIdx * 3 + 1];
          const z = positions[vIdx * 3 + 2];

          tmpN.fromBufferAttribute(normAttr, vIdx).normalize();
          const upDot = THREE.MathUtils.clamp(Math.abs(tmpN.y), 0, 1);
          const sunFacing = THREE.MathUtils.clamp(tmpN.dot(GOLDEN_SUN_DIR) * 0.5 + 0.5, 0, 1);
          const hNorm = THREE.MathUtils.clamp((y - (baseY - 25)) / Math.max(40, peakHeight), 0, 1);
          const patchNoise = this.noise2(x * 0.015 + 1.4, z * 0.015 - 1.4);

          tmpCol.copy(colForestDark).lerp(colForestRich, THREE.MathUtils.smoothstep(patchNoise, 0.25, 0.78));
          const steepMask = 1.0 - THREE.MathUtils.smoothstep(upDot, 0.45, 0.82);
          const rockMix = colMossRock.clone().lerp(colSlateRock, patchNoise);
          tmpCol.lerp(rockMix, steepMask * 0.76);

          const crestMask = THREE.MathUtils.smoothstep(hNorm, 0.62, 0.96) * (0.35 + 0.65 * sunFacing);
          tmpCol.lerp(colSunsetCrest, crestMask * 0.46);

          const baseMist = (1.0 - THREE.MathUtils.smoothstep(hNorm, 0.0, 0.35)) * 0.38;
          tmpCol.lerp(colMistHaze, THREE.MathUtils.clamp(0.16 + baseMist, 0, 0.64));

          colors[vIdx * 3] = tmpCol.r;
          colors[vIdx * 3 + 1] = tmpCol.g;
          colors[vIdx * 3 + 2] = tmpCol.b;

          if (iz >= 1 && iz <= depthSegs - 1 && ix < segsPerSector && hNorm > 0.20 && upDot > 0.40) {
            const rnd = this.hash2((s * 31 + ix) * 1.73 + iz * 11.3, 19.1);
            if (rnd > (isMobile ? 0.48 : 0.30)) {
              pineAnchors.push({
                x: x + (this.hash2(ix, iz + s) - 0.5) * 14,
                y: y - 1.5,
                z: z + (this.hash2(iz, ix + s) - 0.5) * 14,
                scale: 0.85 + this.hash2(ix * 3.1 + s, iz * 5.7) * 0.90,
                yaw: rnd * Math.PI * 2,
              });
            }
          }
        }
      }

      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

      const ridgeMesh = new THREE.Mesh(geo, ridgeMat);
      ridgeMesh.castShadow = false;
      ridgeMesh.receiveShadow = false;
      ridgeMesh.frustumCulled = true;
      ridgeMesh.updateMatrix();
      ridgeMesh.matrixAutoUpdate = false;
      sectorGroup.add(ridgeMesh);

      if (pineAnchors.length > 0) {
        const inst = new THREE.InstancedMesh(pineGeo, pineMat, pineAnchors.length);
        inst.castShadow = false;
        inst.receiveShadow = false;
        inst.frustumCulled = true;
        for (let i = 0; i < pineAnchors.length; i++) {
          const a = pineAnchors[i];
          dummy.position.set(a.x, a.y, a.z);
          dummy.rotation.set(0, a.yaw, 0);
          dummy.scale.setScalar(a.scale);
          dummy.updateMatrix();
          inst.setMatrixAt(i, dummy.matrix);

          const shade = 0.78 + this.hash2(i * 1.9 + s, a.yaw) * 0.36;
          tint.setRGB(0.88 * shade, 1.0 * shade, 0.86 * shade);
          inst.setColorAt(i, tint);
        }
        inst.instanceMatrix.needsUpdate = true;
        if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
        inst.computeBoundingSphere();
        inst.updateMatrix();
        inst.matrixAutoUpdate = false;
        sectorGroup.add(inst);
      }

      // Precompute local bounding sphere for strict per-frame forward view-cone & frustum culling!
      const sectorBox = new THREE.Box3().setFromObject(sectorGroup);
      const localSphere = new THREE.Sphere();
      sectorBox.getBoundingSphere(localSphere);

      sectorGroup.updateMatrix();
      sectorGroup.matrixAutoUpdate = false;
      this.skylineRing.add(sectorGroup);

      this.sectors.push({
        group: sectorGroup,
        localSphere,
        worldSphere: localSphere.clone(),
      });
    }
  }

  public onResize(_height: number, _pixelRatio: number): void {
    // No point-size resize needed
  }

  public update(camera: THREE.PerspectiveCamera): void {
    const pos = camera.position;
    this.skylineRing.position.set(pos.x, pos.y * 0.35, pos.z);
    this.skylineRing.updateMatrixWorld(true);

    // Cull Murree horizon sectors strictly against forward view-cone & camera frustum!
    camera.getWorldPosition(this.camPos);
    camera.getWorldDirection(this.camForward);
    this.projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreen);

    for (let i = 0; i < this.sectors.length; i++) {
      const sec = this.sectors[i];
      sec.worldSphere.center.copy(sec.localSphere.center).add(this.skylineRing.position);
      sec.worldSphere.radius = sec.localSphere.radius;

      this.toSector.subVectors(sec.worldSphere.center, this.camPos);
      if (this.toSector.dot(this.camForward) < -sec.worldSphere.radius - 12.0) {
        sec.group.visible = false;
        continue;
      }

      sec.group.visible = this.frustum.intersectsSphere(sec.worldSphere);
    }
  }
}
