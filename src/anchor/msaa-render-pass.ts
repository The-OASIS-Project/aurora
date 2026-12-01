/* The scene drawn with 4x MSAA, for the memory core's hairlines: into a multisampled target of its
   own (the renderer's antialias setting doesn't reach the composer's targets), then copied into the
   composer's chain, so the ping-pong pair stays plain. Nothing in the memory core depth-tests, so
   the target has no depth buffer. */

import * as THREE from "three";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { CopyShader } from "three/examples/jsm/shaders/CopyShader.js";

export class MsaaRenderPass extends RenderPass {
   private readonly target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples: 4,
      depthBuffer: false
   });
   private readonly copy: THREE.ShaderMaterial;
   private readonly quad: FullScreenQuad;

   constructor(scene: THREE.Scene, camera: THREE.Camera) {
      super(scene, camera);
      this.copy = new THREE.ShaderMaterial({
         uniforms: THREE.UniformsUtils.clone(CopyShader.uniforms),
         vertexShader: CopyShader.vertexShader,
         fragmentShader: CopyShader.fragmentShader
      });
      this.copy.uniforms.tDiffuse.value = this.target.texture;
      this.quad = new FullScreenQuad(this.copy);
   }

   setSize(width: number, height: number): void {
      this.target.setSize(width, height);
   }

   render(
      renderer: THREE.WebGLRenderer,
      writeBuffer: THREE.WebGLRenderTarget,
      readBuffer: THREE.WebGLRenderTarget,
      deltaTime: number,
      maskActive: boolean
   ): void {
      const toScreen = this.renderToScreen;
      this.renderToScreen = false;
      super.render(renderer, writeBuffer, this.target, deltaTime, maskActive);
      this.renderToScreen = toScreen;
      renderer.setRenderTarget(toScreen ? null : readBuffer);
      this.quad.render(renderer);
   }

   dispose(): void {
      this.target.dispose();
      this.copy.dispose();
      this.quad.dispose();
      super.dispose();
   }
}
