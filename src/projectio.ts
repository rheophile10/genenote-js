import type { GraphData, Viewport, MaterializedDetail } from "./types";

export const APP_VERSION = "0.1.0";
const ATTACHMENTS_SUBDIR = "attachments";

type DirHandle = FileSystemDirectoryHandle;

export async function ensureProjectStructure(projectDir: DirHandle): Promise<void> {
  await getOrCreateDir(projectDir, "nodes");

  if (!(await hasEntry(projectDir, "project.json"))) {
    await writeJson(projectDir, "project.json", {
      project_id: crypto.randomUUID(),
      created_at: nowSeconds(),
      version: APP_VERSION,
      viewport: { x: 0, y: 0 },
      config: { attachments_subdir: ATTACHMENTS_SUBDIR },
    });
  }

  if (!(await hasEntry(projectDir, "nodes.json"))) {
    await writeJson(projectDir, "nodes.json", {});
  }

  if (!(await hasEntry(projectDir, "links.json"))) {
    await writeJson(projectDir, "links.json", { edges: [] });
  }
}

export async function loadProjectGraph(projectDir: DirHandle): Promise<GraphData> {
  await ensureProjectStructure(projectDir);

  const storedPositions = (await readJson(projectDir, "nodes.json", {})) as Record<string, unknown>;
  const linksData = (await readJson(projectDir, "links.json", { edges: [] })) as { edges?: { from: string; to: string }[] };

  const nodesRoot = await getOrCreateDir(projectDir, "nodes");
  const nodesById: GraphData["nodes"] = {};

  const nodeDirNames: string[] = [];
  for await (const [name, handle] of nodesRoot.entries()) {
    if (handle.kind === "directory") nodeDirNames.push(name);
  }
  nodeDirNames.sort();

  for (const nodeId of nodeDirNames) {
    const nodeDir = await nodesRoot.getDirectoryHandle(nodeId);
    const nodeJson = (await readJson(nodeDir, "node.json", {})) as Record<string, unknown>;
    const [x, y] = normalizeCoords(storedPositions[nodeId]);
    nodesById[nodeId] = {
      id: nodeId,
      x,
      y,
      title: typeof nodeJson.title === "string" ? nodeJson.title : nodeId,
      materialized: true,
      tags: Array.isArray(nodeJson.tags) ? [...(nodeJson.tags as string[])] : [],
      hidden: Boolean(nodeJson.hidden),
    };
  }

  const edges: GraphData["edges"] = [];
  for (const edge of linksData.edges ?? []) {
    if (edge.from in nodesById && edge.to in nodesById) {
      edges.push({ from: edge.from, to: edge.to });
    }
  }

  return { nodes: nodesById, edges };
}

export async function writeProjectGraph(projectDir: DirHandle, graph: GraphData): Promise<void> {
  await ensureProjectStructure(projectDir);
  await writeJson(projectDir, "nodes.json", buildCoordinatesMap(graph));
  await writeJson(projectDir, "links.json", buildLinksPayload(graph));
}

export async function loadProjectViewport(projectDir: DirHandle): Promise<Viewport> {
  await ensureProjectStructure(projectDir);
  const meta = (await readJson(projectDir, "project.json", {})) as { viewport?: Partial<Viewport> };
  const v = meta.viewport ?? {};
  return { x: Math.trunc(Number(v.x ?? 0)), y: Math.trunc(Number(v.y ?? 0)) };
}

export async function saveProjectViewport(projectDir: DirHandle, x: number, y: number): Promise<void> {
  await ensureProjectStructure(projectDir);
  const meta = (await readJson(projectDir, "project.json", {})) as Record<string, unknown>;
  meta.viewport = { x: Math.trunc(x), y: Math.trunc(y) };
  if (!meta.config) meta.config = { attachments_subdir: ATTACHMENTS_SUBDIR };
  await writeJson(projectDir, "project.json", meta);
}

export async function materializeNode(
  projectDir: DirHandle,
  node: { id: string; title?: string; tags?: string[]; materialized?: boolean },
): Promise<void> {
  await ensureProjectStructure(projectDir);

  const nodesRoot = await getOrCreateDir(projectDir, "nodes");
  const nodeDir = await getOrCreateDir(nodesRoot, node.id);
  await getOrCreateDir(nodeDir, ATTACHMENTS_SUBDIR);

  const title = node.title || node.id;
  await writeJson(nodeDir, "node.json", {
    node_id: node.id,
    created_at: nowSeconds(),
    title,
    tags: [...(node.tags ?? [])],
  });

  if (!(await hasEntry(nodeDir, "data.json"))) {
    await writeJson(nodeDir, "data.json", {});
  }
  if (!(await hasEntry(nodeDir, "notes.txt"))) {
    await writeText(nodeDir, "notes.txt", "");
  }

  node.title = title;
  node.materialized = true;
}

export async function saveMaterializedNode(
  projectDir: DirHandle,
  nodeId: string,
  title: string,
  notesText: string,
): Promise<void> {
  const nodeDir = await getNodeDir(projectDir, nodeId);
  const nodeJson = (await readJson(nodeDir, "node.json", {})) as Record<string, unknown>;
  nodeJson.node_id = nodeId;
  nodeJson.title = title;
  nodeJson.tags = Array.isArray(nodeJson.tags) ? [...(nodeJson.tags as string[])] : [];
  if (!("created_at" in nodeJson)) nodeJson.created_at = nowSeconds();
  await writeJson(nodeDir, "node.json", nodeJson);
  await writeText(nodeDir, "notes.txt", notesText);
}

export async function loadMaterializedNodeDetail(
  projectDir: DirHandle,
  nodeId: string,
): Promise<MaterializedDetail> {
  const nodeDir = await getNodeDir(projectDir, nodeId);
  const nodeJson = (await readJson(nodeDir, "node.json", {})) as Record<string, unknown>;
  const notesText = (await readText(nodeDir, "notes.txt")) ?? "";
  const attachments = await listAttachments(projectDir, nodeId);
  return {
    nodeJson,
    notesText,
    folderName: `nodes/${nodeId}`,
    attachments,
  };
}

export async function listAttachments(
  projectDir: DirHandle,
  nodeId: string,
): Promise<{ name: string }[]> {
  const nodeDir = await getNodeDir(projectDir, nodeId);
  if (!(await hasEntry(nodeDir, ATTACHMENTS_SUBDIR))) return [];
  const attachmentsDir = await nodeDir.getDirectoryHandle(ATTACHMENTS_SUBDIR);
  const out: { name: string }[] = [];
  for await (const [name, handle] of attachmentsDir.entries()) {
    if (handle.kind === "file") out.push({ name });
  }
  out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return out;
}

export async function copyFilesIntoNodeAttachments(
  projectDir: DirHandle,
  nodeId: string,
  files: File[],
): Promise<string[]> {
  const nodeDir = await getNodeDir(projectDir, nodeId);
  const attachmentsDir = await getOrCreateDir(nodeDir, ATTACHMENTS_SUBDIR);
  const existing = new Set<string>();
  for await (const [name, handle] of attachmentsDir.entries()) {
    if (handle.kind === "file") existing.add(name);
  }

  const copied: string[] = [];
  for (const file of files) {
    const targetName = uniqueName(existing, file.name);
    existing.add(targetName);
    const fileHandle = await attachmentsDir.getFileHandle(targetName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(await file.arrayBuffer());
    await writable.close();
    copied.push(targetName);
  }
  return copied;
}

export async function getNodeDir(projectDir: DirHandle, nodeId: string): Promise<DirHandle> {
  const nodesRoot = await getOrCreateDir(projectDir, "nodes");
  return await nodesRoot.getDirectoryHandle(nodeId, { create: true });
}

export async function saveNodeHidden(
  projectDir: DirHandle,
  nodeId: string,
  hidden: boolean,
): Promise<void> {
  const nodeDir = await getNodeDir(projectDir, nodeId);
  const nodeJson = (await readJson(nodeDir, "node.json", {})) as Record<string, unknown>;
  nodeJson.hidden = hidden;
  await writeJson(nodeDir, "node.json", nodeJson);
}

function uniqueName(existing: Set<string>, filename: string): string {
  if (!existing.has(filename)) return filename;
  const dot = filename.lastIndexOf(".");
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const ext = dot > 0 ? filename.slice(dot) : "";
  let i = 1;
  while (true) {
    const candidate = `${stem} (${i})${ext}`;
    if (!existing.has(candidate)) return candidate;
    i++;
  }
}

function buildCoordinatesMap(graph: GraphData): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {};
  const ids = Object.keys(graph.nodes).sort();
  for (const id of ids) {
    const n = graph.nodes[id];
    if (!n.materialized) continue;
    out[id] = [Math.trunc(n.x), Math.trunc(n.y)];
  }
  return out;
}

function buildLinksPayload(graph: GraphData): { edges: { from: string; to: string }[] } {
  const edges: { from: string; to: string }[] = [];
  for (const edge of graph.edges) {
    const f = graph.nodes[edge.from];
    const t = graph.nodes[edge.to];
    if (!f || !t) continue;
    if (!f.materialized || !t.materialized) continue;
    edges.push({ from: edge.from, to: edge.to });
  }
  return { edges };
}

function normalizeCoords(value: unknown): [number, number] {
  if (!Array.isArray(value) || value.length !== 2) return [0, 0];
  return [Math.trunc(Number(value[0]) || 0), Math.trunc(Number(value[1]) || 0)];
}

function nowSeconds(): number {
  return Math.trunc(Date.now() / 1000);
}

async function hasEntry(dir: DirHandle, name: string): Promise<boolean> {
  try {
    await dir.getFileHandle(name);
    return true;
  } catch {
    try {
      await dir.getDirectoryHandle(name);
      return true;
    } catch {
      return false;
    }
  }
}

async function getOrCreateDir(dir: DirHandle, name: string): Promise<DirHandle> {
  return await dir.getDirectoryHandle(name, { create: true });
}

async function readJson(dir: DirHandle, name: string, fallback: unknown): Promise<unknown> {
  const text = await readText(dir, name);
  if (text === null) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

async function writeJson(dir: DirHandle, name: string, data: unknown): Promise<void> {
  const text = asciiEscape(JSON.stringify(data, null, 2)) + "\n";
  await writeText(dir, name, text);
}

async function readText(dir: DirHandle, name: string): Promise<string | null> {
  try {
    const fileHandle = await dir.getFileHandle(name);
    const file = await fileHandle.getFile();
    return await file.text();
  } catch {
    return null;
  }
}

async function writeText(dir: DirHandle, name: string, text: string): Promise<void> {
  const fileHandle = await dir.getFileHandle(name, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(text);
  await writable.close();
}

function asciiEscape(s: string): string {
  return s.replace(/[-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}
