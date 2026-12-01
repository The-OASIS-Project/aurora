/* A radial gradient on the reactor's flat plane: a disc whose colour runs through up to four stops
   from its centre outward (each a radius in design pixels and a linear, premultiplied colour), added
   to the scene. The nucleus glow and the force field's rim light are these. */

import * as THREE from "three";
import type { Rgb } from "./core-palette.ts";

const VERT = `
varying vec2 vPos;
void main() {
   vPos = position.xy;
   gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const FRAG = `
uniform float uStop[4];
uniform vec3 uColor[4];
varying vec2 vPos;
void main() {
   float r = length(vPos);
   vec3 c = uColor[0];
   for (int i = 0; i < 3; i++) {
      if (r > uStop[i]) {
         float span = max(uStop[i + 1] - uStop[i], 1e-3);
         c = mix(uColor[i], uColor[i + 1], clamp((r - uStop[i]) / span, 0.0, 1.0));
      }
   }
   if (r > uStop[3]) discard;
   gl_FragColor = vec4(c, 1.0);
}`;

export class RadialGlow {
   readonly mesh: THREE.Mesh;
   private readonly stops: number[];
   private readonly colors: THREE.Vector3[];

   constructor(outer: number) {
      this.stops = [0, outer / 3, (outer * 2) / 3, outer];
      this.colors = [0, 1, 2, 3].map(() => new THREE.Vector3());
      const mat = new THREE.ShaderMaterial({
         uniforms: { uStop: { value: this.stops }, uColor: { value: this.colors } },
         vertexShader: VERT,
         fragmentShader: FRAG,
         transparent: true,
         blending: THREE.AdditiveBlending,
         depthWrite: false,
         depthTest: false,
         side: THREE.DoubleSide, // flat quads: their winding mustn't hide them
         fog: false
      });
      this.mesh = new THREE.Mesh(new THREE.CircleGeometry(outer, 96), mat);
      this.mesh.frustumCulled = false;
   }

   /* Stop i at radius r (design pixels), in colour c (linear, premultiplied). Radii increase. */
   setStop(i: number, r: number, c: Rgb): void {
      this.stops[i] = r;
      this.colors[i].set(c[0], c[1], c[2]);
   }

   dispose(): void {
      this.mesh.geometry.dispose();
      (this.mesh.material as THREE.Material).dispose();
   }
}
