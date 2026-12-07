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
  private readonly skyUniforms: {
    topColor: { value: THREE.Color };
    bottomColor: { value: THREE.Color };
    nebulaColor: { value: THREE.Color };
    nebulaStrength: { value: number };
  };
  private frameCallback: ((dt: number, elapsed: number) => void) | null = null;
  private elapsedSeconds = 0;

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
          float h = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
          float skyT = pow(max(dir.y, 0.0), 0.55);
          vec3 col = mix(bottomColor, topColor, skyT);
          if (nebulaStrength > 0.01) {
            float band = exp(-pow((dir.y - 0.05) * 4.5, 2.0));
            float swirl = 0.5 + 0.5 * sin(dir.x * 3.5 + dir.z * 2.5);
            col += nebulaColor * band * swirl * nebulaStrength;
            col = mix(bottomColor * 0.7, col, smoothstep(0.0, 0.55, h));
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

    this.resizeHandler = () => {
      const width = window.innerWidth;
      const height = Math.max(1, window.innerHeight);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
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

  public applyEnvironmentTheme(theme: TrackId): void {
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
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement) {
      this.renderer.domElement.parentElement.removeChild(this.renderer.domElement);
    }
  }
}
