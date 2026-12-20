import type { RepresentationProfile } from "./roles.js";

export interface CityNode {
  id: string;
  label: string;
  uri?: string;
  file?: string;
  kind?: string;
  root?: string;
  package?: string;
  generated?: string;
  visibility?: string;
  symbolCount?: number;
  representation?: RepresentationProfile;
}
export interface CityPackage {
  id: string;
  name: string;
  directory: string;
  manifest: string;
  kind: "cargo" | "npm";
}
export interface CityEdge {
  source: string;
  target: string;
  kind: string;
  weight: number;
}
export interface CityGraph {
  nodes: CityNode[];
  edges: CityEdge[];
  packages?: CityPackage[];
}
export interface Community {
  id: string;
  members: string[];
  internalWeight: number;
  boundaryWeight: number;
}
export interface Partition {
  algorithm: string;
  communities: Community[];
  metrics: {
    modularity: number;
    internalWeightRatio: number | null;
    isolatedNodes: number;
    largestCommunityRatio: number;
  };
}
export interface Analysis {
  version: 1;
  graph: CityGraph;
  partitions: Partition[];
  stronglyConnectedComponents: string[][];
  parameters: { jaccardThreshold: number; resolution: number };
}
