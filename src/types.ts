export interface GraphNode {
  id: string;
  x: number;
  y: number;
  title: string;
  materialized: boolean;
  tags?: string[];
  hidden?: boolean;
}

export interface GraphEdge {
  from: string;
  to: string;
}

export interface GraphData {
  nodes: Record<string, GraphNode>;
  edges: GraphEdge[];
}

export interface Viewport {
  x: number;
  y: number;
}

export interface ProjectMetadata {
  project_id: string;
  created_at: number;
  version: string;
  viewport: Viewport;
  config: { attachments_subdir: string };
}

export interface MaterializedDetail {
  nodeJson: Record<string, unknown>;
  notesText: string;
  folderName: string;
  attachments: { name: string }[];
}
