/**
 * Detail culling over a grid: a body smaller than `minPx` pixels on the screen, or outside the view, is not drawn this
 * frame. A hall holds thousands of bodies (6 371 in the test hall), most of them small parts far away: a sprinkler's
 * bulb 60 m off is a fraction of a pixel, and its triangles cost as much as a near one's. The bodies are held in a
 * uniform grid of cells (`cellMm`) by their bounding spheres; a cell outside the view's frustum, or whose largest body is
 * below the size, drops every body in it with one test, and the cells left test their bodies one by one.
 *
 * It hides only what was shown and gives each back after the frame (`apply` returns the restore), so a body hidden by
 * the person stays hidden and nothing is written into the document.
 */
import * as THREE from "three";

interface Item {
  object: THREE.Object3D;
  centre: THREE.Vector3;
  radius: number;
}
interface Cell {
  items: Item[];
  sphere: THREE.Sphere;
  largest: number;
}

export class DetailCulling {
  private cells: Cell[] = [];
  private readonly frustum = new THREE.Frustum();
  private readonly m = new THREE.Matrix4();
  stats = { cells: 0, bodies: 0, culled: 0, outside: 0, small: 0 };

  constructor(
    private readonly cellMm = 10000,
    private readonly minPx = 2.5,
  ) {}

  /** Index the meshes of `groups` (their world bounds now). Called when the bodies change. */
  rebuild(groups: THREE.Object3D[]): void {
    const byCell = new Map<string, Item[]>();
    const box = new THREE.Box3(), sphere = new THREE.Sphere();
    let n = 0;
    for (const g of groups)
      g.traverse((o) => {
        const mesh = o as THREE.Mesh;
        // An instanced mesh's geometry is one instance's (a printed part's one bead, a millimetre long): its size and
        // place say nothing of what it draws, and it moves with its link. The renderer culls it by its own sphere.
        if (!mesh.isMesh || !mesh.geometry || (mesh as unknown as THREE.BatchedMesh).isBatchedMesh || (mesh as THREE.InstancedMesh).isInstancedMesh) return;
        const geo = mesh.geometry as THREE.BufferGeometry;
        if (!geo.boundingBox) geo.computeBoundingBox();
        if (!geo.boundingBox || geo.boundingBox.isEmpty()) return;
        mesh.updateWorldMatrix(true, false);
        box.copy(geo.boundingBox).applyMatrix4(mesh.matrixWorld).getBoundingSphere(sphere);
        const key = `${Math.floor(sphere.center.x / this.cellMm)},${Math.floor(sphere.center.y / this.cellMm)},${Math.floor(sphere.center.z / this.cellMm)}`;
        let list = byCell.get(key);
        if (!list) byCell.set(key, (list = []));
        list.push({ object: mesh, centre: sphere.center.clone(), radius: sphere.radius });
        n++;
      });
    this.cells = [...byCell.values()].map((items) => {
      const b = new THREE.Box3();
      for (const it of items) b.expandByPoint(it.centre.clone().addScalar(it.radius)).expandByPoint(it.centre.clone().addScalar(-it.radius));
      return { items, sphere: b.getBoundingSphere(new THREE.Sphere()), largest: Math.max(...items.map((i) => i.radius)) };
    });
    this.stats = { cells: this.cells.length, bodies: n, culled: 0, outside: 0, small: 0 };
  }

  /** Hide what is out of the view or below the size for this frame; the returned function shows it again. */
  apply(camera: THREE.PerspectiveCamera, heightPx: number): () => void {
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    // Pixels per millimetre of radius at one millimetre's distance.
    const k = heightPx / (2 * Math.tan((camera.fov * Math.PI) / 360));
    const eye = camera.position, hidden: THREE.Object3D[] = [];
    const hide = (o: THREE.Object3D) => {
      if (!o.visible) return;
      o.visible = false;
      hidden.push(o);
    };
    let outside = 0, small = 0;
    for (const c of this.cells) {
      const d = Math.max(1, c.sphere.center.distanceTo(eye) - c.sphere.radius);
      const out = !this.frustum.intersectsSphere(c.sphere);
      if (out || (2 * c.largest * k) / d < this.minPx) {
        if (out) outside++;
        else small++;
        for (const it of c.items) hide(it.object);
        continue;
      }
      for (const it of c.items) {
        const di = Math.max(1, it.centre.distanceTo(eye) - it.radius);
        if ((2 * it.radius * k) / di < this.minPx) hide(it.object);
      }
    }
    this.stats = { ...this.stats, culled: hidden.length, outside, small };
    return () => {
      for (const o of hidden) o.visible = true;
    };
  }
}
