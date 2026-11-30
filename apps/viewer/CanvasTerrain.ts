import * as THREE from 'three';

type Face = { depth: number; points: number[]; paint: string; line: boolean; alpha: number };

// Draws the same Three.js meshes when WebGL is unavailable in the viewing browser.
export class CanvasTerrain {
  domElement = document.createElement('canvas');
  private context = this.domElement.getContext('2d')!;
  private width = 1;
  private height = 1;
  private ratio = 1;

  setPixelRatio(ratio: number) { this.ratio = ratio; }
  setSize(width: number, height: number) {
    this.width = width; this.height = height;
    this.domElement.width = width * this.ratio; this.domElement.height = height * this.ratio;
    this.domElement.style.width = width + 'px'; this.domElement.style.height = height + 'px';
  }
  render(scene: THREE.Scene, camera: THREE.Camera) {
    const faces: Face[] = [];
    const projectionView = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const localMatrix = new THREE.Matrix4();
    const vector = new THREE.Vector3();
    const normal = new THREE.Vector3(), edge = new THREE.Vector3();
    const light = new THREE.Vector3(-.32, .86, .40).normalize();
    const points = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const color = new THREE.Color();
    scene.updateMatrixWorld(true);
    scene.traverseVisible(item => {
      const line = item instanceof THREE.Line;
      if (!(item instanceof THREE.Mesh) && !line) return;
      const material = item.material as THREE.MeshStandardMaterial;
      const positions = item.geometry.getAttribute('position'), vertices = item.geometry.index;
      if (!positions?.count) return;
      const colors = item.geometry.getAttribute('color'), step = line ? 2 : 3;
      localMatrix.multiplyMatrices(projectionView, item.matrixWorld);
      const count = vertices?.count ?? positions.count;
      for (let i = 0; i + step <= count; i += step) {
        const projected: number[] = [];
        let depth = 0;
        for (let j = 0; j < step; j++) {
          const index = vertices ? vertices.getX(i + j) : i + j;
          vector.fromBufferAttribute(positions, index);
          points[j].copy(vector).applyMatrix4(item.matrixWorld);
          vector.applyMatrix4(localMatrix);
          projected.push((vector.x + 1) * this.width / 2, (1 - vector.y) * this.height / 2);
          depth += vector.z / step;
        }
        const facing = (projected[2] - projected[0]) * (projected[5] - projected[1]) - (projected[3] - projected[1]) * (projected[4] - projected[0]);
        if (!line && material.side !== THREE.DoubleSide && facing >= 0) continue;
        if (colors && material.vertexColors) color.fromBufferAttribute(colors, vertices ? vertices.getX(i) : i);
        else color.copy(material.color);
        if (!line && material instanceof THREE.MeshStandardMaterial) {
          edge.subVectors(points[2], points[0]);
          normal.subVectors(points[1], points[0]).cross(edge).normalize();
          color.multiplyScalar(.76 + Math.max(0, normal.dot(light)) * .42);
        }
        faces.push({ depth, points: projected, paint: color.getStyle(), line, alpha: material.opacity });
      }
    });
    faces.sort((a, b) => b.depth - a.depth);
    const ctx = this.context;
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    for (const face of faces) {
      const [ax, ay, bx, by, cx, cy] = face.points;
      ctx.globalAlpha = face.alpha;
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
      ctx.strokeStyle = face.paint;
      if (face.line) { ctx.lineWidth = .9; ctx.stroke(); }
      else {
        ctx.lineTo(cx, cy); ctx.closePath(); ctx.fillStyle = face.paint; ctx.fill();
        if (face.alpha === 1) { ctx.lineWidth = .65; ctx.stroke(); }
      }
    }
    ctx.globalAlpha = 1;
  }
  dispose() { this.domElement.width = 1; this.domElement.height = 1; }
}
