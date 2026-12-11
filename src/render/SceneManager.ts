import * as THREE from 'three';
import type { TrackId } from '../config/tracks.ts';

export interface SceneManagerOptions {
  readonly container: HTMLElement;
}

export class SceneManager {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly sunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;

  private readonly timer: THREE.Timer;
  private readonly resizeHandler: () => void;
  private readonly skyMesh: THREE.Mesh;
  private readonly pmremGenerator: THREE.PMREMGenerator;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private currentEnvTheme: TrackId | null = null;
  private readonly skyUniforms: {
    topColor: { value: THREE.Color };
    bottomColor: { value: THREE.Color };
    nebulaColor: { value: THREE.Color };
    nebulaStrength: { value: number };
  };
  private frameCallback: ((dt: number, elapsed: number) => void) | null = null;
  private elapsedSeconds = 0;
  private pixelRatioCap = 1.5;

  constructor(options: SceneManagerOptions) {
    const { container } = options;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    // 4GB VRAM guardrail: cap pixel ratio at 1.5
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    const skyColor = new THREE.Color(0x9ed9ff);
    this.scene.background = skyColor;
    this.scene.fog = new THREE.Fog(0xaadfff, 200, 500);

    // Lightweight sky-dome gradient shader (1 draw call, zero post-processing)
    this.skyUniforms = {
      topColor: { value: new THREE.Color(0x2878e8) },
      bottomColor: { value: new THREE.Color(0xc4ebff) },
      nebulaColor: { value: new THREE.Color(0x7c2ae8) },
      nebulaStrength: { value: 0.0 },
    };
    const skyGeo = new THREE.SphereGeometry(520, 20, 12);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: this.skyUniforms,
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 topColor;
        uniform vec3 bottomColor;
        uniform vec3 nebulaColor;
        uniform float nebulaStrength;
        varying vec3 vWorldPos;
        void main() {
          vec3 dir = normalize(vWorldPos);
          float skyT = pow(max(dir.y, 0.0), 0.72);
          vec3 col = mix(bottomColor, topColor, skyT);
          if (nebulaStrength > 0.01) {
            float band = exp(-pow((dir.y - 0.03) * 3.1, 2.0));
            float swirl = 0.72 + 0.28 * sin(dir.x * 2.5 + dir.z * 2.0);
            col += nebulaColor * band * swirl * nebulaStrength;
            col = mix(bottomColor * 0.88, col, smoothstep(-0.18, 0.06, dir.y));
          }
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(skyGeo, skyMat);
    this.skyMesh.name = 'sky-dome';
    this.scene.add(this.skyMesh);

    this.camera = new THREE.PerspectiveCamera(
      60,
      window.innerWidth / window.innerHeight,
      0.5,
      650,
    );

    // 4GB VRAM guardrail: single HemisphereLight + single DirectionalLight (max 1024x1024 shadow map)
    this.hemiLight = new THREE.HemisphereLight(0xbbe6ff, 0x3b6e35, 0.95);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff5e4, 2.4);
    this.sunLight.position.set(45, 70, 35);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.04;

    const shadowCam = this.sunLight.shadow.camera;
    shadowCam.near = 5;
    shadowCam.far = 220;
    shadowCam.left = -55;
    shadowCam.right = 55;
    shadowCam.top = 55;
    shadowCam.bottom = -55;

    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.timer = new THREE.Timer();
    this.timer.connect(document);
    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);

    this.resizeHandler = () => {
      const width = window.innerWidth;
      const height = Math.max(1, window.innerHeight);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.pixelRatioCap));
      this.renderer.setSize(width, height);
    };
    window.addEventListener('resize', this.resizeHandler);

    // Expose for runtime smoke checks and console inspection
    Object.assign(window, {
      renderer: this.renderer,
      scene: this.scene,
      camera: this.camera,
    });
  }

  private buildThemeEnvironment(theme: TrackId): void {
    if (this.currentEnvTheme === theme && this.envRenderTarget) return;
    this.currentEnvTheme = theme;

    const envScene = new THREE.Scene();
    const disposables: Array<{ dispose: () => void }> = [];

    const domeGeo = new THREE.SphereGeometry(12, 16, 10);
    disposables.push(domeGeo);

    if (theme === 'orbital_tube') {
      const domeMat = new THREE.MeshBasicMaterial({
        color: 0x0b1228,
        side: THREE.BackSide,
      });
      disposables.push(domeMat);
      envScene.add(new THREE.Mesh(domeGeo, domeMat));

      const panelGeo = new THREE.PlaneGeometry(10, 6);
      disposables.push(panelGeo);

      const cyanPanelMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x00f5ff).multiplyScalar(2.4),
        side: THREE.DoubleSide,
      });
      const magentaPanelMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xe879f9).multiplyScalar(2.1),
        side: THREE.DoubleSide,
      });
      const starPanelMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xdcecff).multiplyScalar(1.9),
        side: THREE.DoubleSide,
      });
      disposables.push(cyanPanelMat, magentaPanelMat, starPanelMat);

      const pCyan = new THREE.Mesh(panelGeo, cyanPanelMat);
      pCyan.position.set(7, 4, 4);
      pCyan.lookAt(0, 0, 0);

      const pMag = new THREE.Mesh(panelGeo, magentaPanelMat);
      pMag.position.set(-7, 3.5, -4);
      pMag.lookAt(0, 0, 0);

      const pTop = new THREE.Mesh(panelGeo, starPanelMat);
      pTop.position.set(0, 8, -2);
      pTop.lookAt(0, 0, 0);

      envScene.add(pCyan, pMag, pTop);
    } else if (theme === 'canyon_mirage') {
      const domeMat = new THREE.MeshBasicMaterial({
        color: 0x4b93d8,
        side: THREE.BackSide,
      });
      disposables.push(domeMat);
      envScene.add(new THREE.Mesh(domeGeo, domeMat));

      const panelGeo = new THREE.PlaneGeometry(12, 7);
      disposables.push(panelGeo);

      const sunPanelMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xffda8f).multiplyScalar(2.8),
        side: THREE.DoubleSide,
      });
      const horizonBounceMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xffb978).multiplyScalar(1.5),
        side: THREE.DoubleSide,
      });
      const sandBounceMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xc27038).multiplyScalar(1.05),
        side: THREE.DoubleSide,
      });
      disposables.push(sunPanelMat, horizonBounceMat, sandBounceMat);

      const pSun = new THREE.Mesh(panelGeo, sunPanelMat);
      pSun.position.set(6, 7.5, 5);
      pSun.lookAt(0, 0, 0);

      const pHorizon = new THREE.Mesh(panelGeo, horizonBounceMat);
      pHorizon.position.set(-6, 4.5, -5);
      pHorizon.lookAt(0, 0, 0);

      const pSand = new THREE.Mesh(panelGeo, sandBounceMat);
      pSand.position.set(0, -7, 0);
      pSand.lookAt(0, 0, 0);

      envScene.add(pSun, pHorizon, pSand);
    } else if (theme === 'temple_canopy') {
      const domeMat = new THREE.MeshBasicMaterial({
        color: 0x4b9991,
        side: THREE.BackSide,
      });
      disposables.push(domeMat);
      envScene.add(new THREE.Mesh(domeGeo, domeMat));

      const panelGeo = new THREE.PlaneGeometry(12, 7);
      disposables.push(panelGeo);

      const sunPanelMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xffe9a8).multiplyScalar(2.5),
        side: THREE.DoubleSide,
      });
      const canopyBounceMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x75d6bc).multiplyScalar(1.85),
        side: THREE.DoubleSide,
      });
      const mossBounceMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x44753d).multiplyScalar(1.15),
        side: THREE.DoubleSide,
      });
      disposables.push(sunPanelMat, canopyBounceMat, mossBounceMat);

      const pSun = new THREE.Mesh(panelGeo, sunPanelMat);
      pSun.position.set(6, 7.5, 5);
      pSun.lookAt(0, 0, 0);

      const pCanopy = new THREE.Mesh(panelGeo, canopyBounceMat);
      pCanopy.position.set(-6, 5, -5);
      pCanopy.lookAt(0, 0, 0);

      const pMoss = new THREE.Mesh(panelGeo, mossBounceMat);
      pMoss.position.set(0, -7, 0);
      pMoss.lookAt(0, 0, 0);

      envScene.add(pSun, pCanopy, pMoss);
    } else if (theme === 'neo_tokyo_drift') {
      const domeMat = new THREE.MeshBasicMaterial({
        color: 0x0b0d24,
        side: THREE.BackSide,
      });
      disposables.push(domeMat);
      envScene.add(new THREE.Mesh(domeGeo, domeMat));

      const panelGeo = new THREE.PlaneGeometry(12, 7);
      disposables.push(panelGeo);

      const magentaPanelMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xec4899).multiplyScalar(2.6),
        side: THREE.DoubleSide,
      });
      const cyanPanelMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x22d3ee).multiplyScalar(2.5),
        side: THREE.DoubleSide,
      });
      const amberPanelMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xf59e0b).multiplyScalar(2.1),
        side: THREE.DoubleSide,
      });
      const skyPanelMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x93c5fd).multiplyScalar(1.35),
        side: THREE.DoubleSide,
      });
      disposables.push(magentaPanelMat, cyanPanelMat, amberPanelMat, skyPanelMat);

      const pMag = new THREE.Mesh(panelGeo, magentaPanelMat);
      pMag.position.set(7, 3.8, 4.5);
      pMag.lookAt(0, 0, 0);

      const pCyan = new THREE.Mesh(panelGeo, cyanPanelMat);
      pCyan.position.set(-7, 3.8, -4.5);
      pCyan.lookAt(0, 0, 0);

      const pAmber = new THREE.Mesh(panelGeo, amberPanelMat);
      pAmber.position.set(-2, 3.2, 7.5);
      pAmber.lookAt(0, 0, 0);

      const pTop = new THREE.Mesh(panelGeo, skyPanelMat);
      pTop.position.set(0, 8, 0);
      pTop.lookAt(0, 0, 0);

      envScene.add(pMag, pCyan, pAmber, pTop);
    } else {
      const domeMat = new THREE.MeshBasicMaterial({
        color: 0x5aa8e8,
        side: THREE.BackSide,
      });
      disposables.push(domeMat);
      envScene.add(new THREE.Mesh(domeGeo, domeMat));

      const panelGeo = new THREE.PlaneGeometry(12, 7);
      disposables.push(panelGeo);

      const sunPanelMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xffdfa0).multiplyScalar(2.6),
        side: THREE.DoubleSide,
      });
      const skyBounceMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x9be2ff).multiplyScalar(1.6),
        side: THREE.DoubleSide,
      });
      const turfBounceMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x4f7d40).multiplyScalar(0.9),
        side: THREE.DoubleSide,
      });
      disposables.push(sunPanelMat, skyBounceMat, turfBounceMat);

      const pSun = new THREE.Mesh(panelGeo, sunPanelMat);
      pSun.position.set(6, 7, 5);
      pSun.lookAt(0, 0, 0);

      const pSky = new THREE.Mesh(panelGeo, skyBounceMat);
      pSky.position.set(-6, 5, -5);
      pSky.lookAt(0, 0, 0);

      const pGround = new THREE.Mesh(panelGeo, turfBounceMat);
      pGround.position.set(0, -7, 0);
      pGround.lookAt(0, 0, 0);

      envScene.add(pSun, pSky, pGround);
    }

    const nextTarget = this.pmremGenerator.fromScene(envScene, 0.04);
    for (const d of disposables) d.dispose();

    const prevTarget = this.envRenderTarget;
    this.envRenderTarget = nextTarget;
    this.scene.environment = nextTarget.texture;
    this.scene.environmentIntensity =
      theme === 'orbital_tube'
        ? 0.92
        : theme === 'canyon_mirage'
          ? 0.9
          : theme === 'temple_canopy'
            ? 0.92
            : theme === 'neo_tokyo_drift'
              ? 1.05
              : 0.85;
    if (prevTarget) {
      prevTarget.dispose();
    }
  }

  public applyEnvironmentTheme(theme: TrackId): void {
    this.buildThemeEnvironment(theme);
    if (theme === 'orbital_tube') {
      const bg = new THREE.Color(0x060918);
      this.scene.background = bg;
      this.scene.fog = new THREE.Fog(0x080c20, 260, 620);
      this.skyUniforms.topColor.value.setHex(0x040714);
      this.skyUniforms.bottomColor.value.setHex(0x161238);
      this.skyUniforms.nebulaColor.value.setHex(0x8b1e9c);
      this.skyUniforms.nebulaStrength.value = 0.55;

      this.hemiLight.color.setHex(0x7be8ff);
      this.hemiLight.groundColor.setHex(0x2a1442);
      this.hemiLight.intensity = 1.05;
      this.sunLight.color.setHex(0xdcecff);
      this.sunLight.intensity = 2.2;
    } else if (theme === 'canyon_mirage') {
      const bg = new THREE.Color(0xf7cfa0);
      this.scene.background = bg;
      this.scene.fog = new THREE.Fog(0xf5c894, 195, 520);
      this.skyUniforms.topColor.value.setHex(0x1b66c9);
      this.skyUniforms.bottomColor.value.setHex(0xffcfa1);
      this.skyUniforms.nebulaStrength.value = 0.0;

      this.hemiLight.color.setHex(0x9be2ff);
      this.hemiLight.groundColor.setHex(0xb86635);
      this.hemiLight.intensity = 1.0;
      this.sunLight.color.setHex(0xfff1d6);
      this.sunLight.intensity = 2.65;
    } else if (theme === 'temple_canopy') {
      const bg = new THREE.Color(0x7ab8a4);
      this.scene.background = bg;
      this.scene.fog = new THREE.Fog(0x7ab8a4, 110, 340);
      this.skyUniforms.topColor.value.setHex(0x2b6e7d);
      this.skyUniforms.bottomColor.value.setHex(0xa7d8bf);
      this.skyUniforms.nebulaColor.value.setHex(0x5aa69e);
      this.skyUniforms.nebulaStrength.value = 0.26;

      this.hemiLight.color.setHex(0xc2f5e9);
      this.hemiLight.groundColor.setHex(0x3b6337);
      this.hemiLight.intensity = 1.28;
      this.sunLight.color.setHex(0xfff2cc);
      this.sunLight.intensity = 2.45;
    } else if (theme === 'neo_tokyo_drift') {
      const bg = new THREE.Color(0x171636);
      this.scene.background = bg;
      this.scene.fog = new THREE.Fog(0x171636, 130, 390);
      this.skyUniforms.topColor.value.setHex(0x090e29);
      this.skyUniforms.bottomColor.value.setHex(0x1c1840);
      this.skyUniforms.nebulaColor.value.setHex(0x6d287d);
      this.skyUniforms.nebulaStrength.value = 0.34;

      this.hemiLight.color.setHex(0x67e8f9);
      this.hemiLight.groundColor.setHex(0x281454);
      this.hemiLight.intensity = 0.96;
      this.sunLight.color.setHex(0xdbeafe);
      this.sunLight.intensity = 2.1;
    } else {
      const bg = new THREE.Color(0x9ed9ff);
      this.scene.background = bg;
      this.scene.fog = new THREE.Fog(0xaadfff, 200, 500);
      this.skyUniforms.topColor.value.setHex(0x2878e8);
      this.skyUniforms.bottomColor.value.setHex(0xc4ebff);
      this.skyUniforms.nebulaStrength.value = 0.0;

      this.hemiLight.color.setHex(0xbbe6ff);
      this.hemiLight.groundColor.setHex(0x3b6e35);
      this.hemiLight.intensity = 0.95;
      this.sunLight.color.setHex(0xfff5e4);
      this.sunLight.intensity = 2.4;
    }
  }

  public setShadowTarget(x: number, y: number, z: number): void {
    this.sunLight.target.position.set(x, y, z);
    this.sunLight.position.set(x + 45, y + 70, z + 35);
    this.sunLight.target.updateMatrixWorld();
  }

  public setResolutionScale(cap: number): void {
    // 4GB VRAM guardrail: never exceed 1.5x pixel ratio
    this.pixelRatioCap = Math.max(1.0, Math.min(1.5, cap));
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.pixelRatioCap));
    this.renderer.setSize(window.innerWidth, Math.max(1, window.innerHeight));
  }

  public setShadowsEnabled(enabled: boolean): void {
    this.renderer.shadowMap.enabled = enabled;
    this.sunLight.castShadow = enabled;
    this.renderer.shadowMap.needsUpdate = true;
  }

  public start(onFrame: (dt: number, elapsed: number) => void): void {
    this.frameCallback = onFrame;
    this.renderer.setAnimationLoop(() => {
      this.timer.update();
      const dt = Math.min(Math.max(this.timer.getDelta(), 0), 0.1);
      this.elapsedSeconds += dt;
      if (this.frameCallback) {
        this.frameCallback(dt, this.elapsedSeconds);
      }
      this.renderer.render(this.scene, this.camera);
    });
  }

  public stop(): void {
    this.renderer.setAnimationLoop(null);
  }

  public dispose(): void {
    this.stop();
    window.removeEventListener('resize', this.resizeHandler);
    this.timer.dispose();
    this.skyMesh.geometry.dispose();
    (this.skyMesh.material as THREE.Material).dispose();
    this.scene.environment = null;
    if (this.envRenderTarget) {
      this.envRenderTarget.dispose();
      this.envRenderTarget = null;
    }
    this.pmremGenerator.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement) {
      this.renderer.domElement.parentElement.removeChild(this.renderer.domElement);
    }
  }
}
