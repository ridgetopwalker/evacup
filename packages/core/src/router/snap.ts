import { haversineDistance } from "../geo/index.js";
import { earthRadiusM, radians } from "../geo/path.js";
import type { LngLat, RoutingNode } from "../types.js";

const cellSizeM = 500;
const coordinateSlackM = 1e-6;
const cell = (value: number) => Math.floor(value / cellSizeM);
const cellKey = (x: number, y: number, z: number) => `${x},${y},${z}`;

/** Cartesian coordinates on the same sphere used for great-circle distances. */
function spherePoint([lng, lat]: LngLat): readonly [number, number, number] {
  const parallelRadius = earthRadiusM * Math.cos(lat * radians);
  return [parallelRadius * Math.cos(lng * radians), parallelRadius * Math.sin(lng * radians),
    earthRadiusM * Math.sin(lat * radians)];
}

interface Snap {
  readonly node: RoutingNode;
  readonly distanceM: number;
}

function nearest(point: LngLat, nodes: readonly RoutingNode[], best?: Snap): Snap | undefined {
  for (const node of nodes) {
    const distanceM = haversineDistance(point, node.coordinates);
    if (!best || distanceM < best.distanceM || (distanceM === best.distanceM && node.id < best.node.id)) {
      best = { node, distanceM };
    }
  }
  return best;
}

/**
 * Buckets graph nodes once for both start and target snaps. The Cartesian grid
 * has no seam at the antimeridian and works at the poles. Distance and ties
 * are evaluated with the same great-circle calculation as a full scan.
 */
export function indexGraphNodes(nodes: readonly RoutingNode[]): (point: LngLat) => Snap | undefined {
  const buckets = new Map<string, RoutingNode[]>();
  for (const node of nodes) {
    const [x, y, z] = spherePoint(node.coordinates);
    const key = cellKey(cell(x), cell(y), cell(z));
    const bucket = buckets.get(key) ?? [];
    bucket.push(node);
    buckets.set(key, bucket);
  }

  return (point) => {
    const [x, y, z] = spherePoint(point);
    for (let radiusM = cellSizeM / 2; ; radiusM *= 2) {
      // A chord is no longer than the arc along the sphere. Every node within
      // radiusM by great-circle distance therefore falls in this cube, with a
      // little slack for floating-point rounding at the edges.
      const extent = radiusM + coordinateSlackM;
      const minX = cell(x - extent), maxX = cell(x + extent);
      const minY = cell(y - extent), maxY = cell(y + extent);
      const minZ = cell(z - extent), maxZ = cell(z + extent);
      const cells = (maxX - minX + 1) * (maxY - minY + 1) * (maxZ - minZ + 1);
      // Small or sparse graphs and distant fixes can make a full scan cheaper
      // than probing many empty cells.
      if (cells > buckets.size) return nearest(point, nodes);

      let best: Snap | undefined;
      for (let cx = minX; cx <= maxX; cx++) {
        for (let cy = minY; cy <= maxY; cy++) {
          for (let cz = minZ; cz <= maxZ; cz++) {
            const bucket = buckets.get(cellKey(cx, cy, cz));
            if (bucket) best = nearest(point, bucket, best);
          }
        }
      }
      if (best && best.distanceM <= radiusM) return best;
    }
  };
}
