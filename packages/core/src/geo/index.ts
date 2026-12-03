import type {
  BoundingBox,
  ClassifyZoneLocation,
  DistanceToPolygonBoundary,
  HaversineDistance,
  PointInPolygon,
} from "../types.js";

export const pointInPolygon: PointInPolygon = () => {
  throw new Error("Point-in-polygon is not implemented");
};

export const haversineDistance: HaversineDistance = () => {
  throw new Error("Haversine distance is not implemented");
};

export const boundingBox: BoundingBox = () => {
  throw new Error("Bounding box calculation is not implemented");
};

export const distanceToPolygonBoundary: DistanceToPolygonBoundary = () => {
  throw new Error("Distance to polygon boundary is not implemented");
};

export const classifyZoneLocation: ClassifyZoneLocation = () => {
  throw new Error("Zone classification is not implemented");
};
