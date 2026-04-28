import { runtime as bootPlastron } from "plastron";
import type { State, Cel, DehydratedCel } from "plastron/state/index.js";
import { materializeNode, saveNodeHidden } from "./projectio";
import {
  EXAMPLE_SEGMENT_NAMES,
  EXAMPLE_SEGMENTS_BY_NAME,
  EXAMPLE_SEGMENT_NOTES,
  exampleLambdas,
  exampleFnRegistry,
} from "./exampleSegments";

export const RESERVED_SEGMENTS: readonly string[] = ["config", "indexes", "state", "input"];

const RESERVED_POSITIONS: Record<string, [number, number]> = {
  config: [120, 120],
  indexes: [320, 120],
  state: [120, 280],
  input: [320, 280],
};

const EXAMPLE_POSITIONS: Record<string, [number, number]> = {
  weather: [560, 160],
  clothing: [620, 360],
};

const RESERVED_NOTES: Record<string, string> = {
  config: [
    "config — runtime configuration segment.",
    "",
    "Holds user-tunable defaults that shape how plastron runs:",
    "  config_recalculation — recalc mode (automatic / manual / etc.) and interval",
    "  config_schemas       — registered Zod schemas used for strict-type checks",
    "  config_opAliases     — formula operator aliases (+, -, *, ➕, 🔗, etc.)",
    "  changeIndexConfig    — controls how change-index cels are populated",
    "",
    "Also holds runtime-populated bookkeeping cels:",
    "  changeIndices        — what changed in the last cycle",
    "  errors               — Record<celKey, ErrorInfo> for cels currently in error",
    "",
    "Edit a config_* cel and press ▶ Play to apply the new setting.",
    "",
  ].join("\n"),
  indexes: [
    "indexes — derived graph data segment.",
    "",
    "Every cel in here is computed from the live cel map. Don't edit by hand —",
    "they're snapshots of internal structure that the engine maintains:",
    "  tagIndex             — Map<tag, celKeys[]>",
    "  downstreamTopology   — for each cel, which cels depend on it",
    "  dynamicCascade       — cels marked dynamic that fire every cycle",
    "  dynamicKeys          — keys of dynamic cels",
    "  flushIndex           — segmentKey → celKeys[] for fast flush()",
    "  segmentCelsIndex     — segmentKey → celKeys[] (general lookup)",
    "",
    "Useful for inspecting the graph but not for direct editing.",
    "",
  ].join("\n"),
  state: [
    "state — state-level methods exposed as cels.",
    "",
    "Each cel's `v` holds a bound function reference. Lambdas can pull these in",
    "via inputMap and call them from inside a cycle:",
    "  state_flush          — (segmentKey) → void. Burn an entire segment.",
    "  state_hydrate        — (cels, lambdas?, fnRegistry?) → Promise<State>.",
    "                         Add more segments at runtime.",
    "",
    "These show up as readOnly value cels with function values. They aren't",
    "directly editable — `touch` them via input.touch from a lambda if you",
    "need to force downstream re-evaluation.",
    "",
  ].join("\n"),
  input: [
    "input — input-level methods exposed as cels.",
    "",
    "Each cel's `v` is a bound function from the Input surface. Lambdas can",
    "inputMap to these and invoke writes/reads from inside a cycle:",
    "  input_get            — (key) → unknown.        Read a cel.",
    "  input_set            — (key, value) → Promise. Single write, one cycle.",
    "  input_batch          — ([key,value][]) → Promise. Merged writes.",
    "  input_touch          — (key) → Promise.        Re-fire cel + downstream.",
    "  input_consume        — () → Promise.           Drain the pending buffer.",
    "",
    "These show up with empty values in the cel editor because the value is",
    "a function, not data. The cel editor will mark them as [function].",
    "",
  ].join("\n"),
};

type DirHandle = FileSystemDirectoryHandle;

export async function bootAndSnapshot(projectDir: DirHandle): Promise<State> {
  const userSegments = await loadUserSegments(projectDir);
  const examplesToInclude: Record<string, DehydratedCel>[] = [];
  for (const name of EXAMPLE_SEGMENT_NAMES) {
    if (!(await hasNodeFolder(projectDir, name))) {
      examplesToInclude.push(EXAMPLE_SEGMENTS_BY_NAME[name]);
    }
  }
  const state = await bootPlastron(
    [...userSegments, ...examplesToInclude],
    [exampleLambdas],
    exampleFnRegistry,
  );
  await snapshotAllSegments(projectDir, state);
  await ensureSegmentNotes(projectDir);
  await ensureInitialPositions(projectDir);
  await persistDerivedEdges(projectDir, state);
  return state;
}

export function deriveSegmentEdges(state: State): { from: string; to: string }[] {
  const seen = new Set<string>();
  const edges: { from: string; to: string }[] = [];
  for (const cel of state.Cels.values()) {
    const downstream = cel.segment;
    if (!downstream || !cel.inputMap) continue;
    for (const target of Object.values(cel.inputMap)) {
      const refs = Array.isArray(target) ? target : [target];
      for (const refKey of refs) {
        const upstream = state.Cels.get(refKey);
        if (!upstream || !upstream.segment) continue;
        if (upstream.segment === downstream) continue;
        const key = `${upstream.segment}->${downstream}`;
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({ from: upstream.segment, to: downstream });
      }
    }
  }
  return edges;
}

export async function persistDerivedEdges(projectDir: DirHandle, state: State): Promise<void> {
  const edges = deriveSegmentEdges(state);
  const fileHandle = await projectDir.getFileHandle("links.json", { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(JSON.stringify({ edges }, null, 2) + "\n");
  await writable.close();
}

async function hasNodeFolder(projectDir: DirHandle, segmentName: string): Promise<boolean> {
  const nodesRoot = await projectDir.getDirectoryHandle("nodes", { create: true });
  try {
    await nodesRoot.getDirectoryHandle(segmentName);
    return true;
  } catch {
    return false;
  }
}

async function ensureSegmentNotes(projectDir: DirHandle): Promise<void> {
  const nodesRoot = await projectDir.getDirectoryHandle("nodes", { create: true });
  const allNotes: Record<string, string> = { ...RESERVED_NOTES, ...EXAMPLE_SEGMENT_NOTES };
  for (const [segmentName, text] of Object.entries(allNotes)) {
    let nodeDir: DirHandle;
    try {
      nodeDir = await nodesRoot.getDirectoryHandle(segmentName);
    } catch {
      continue;
    }
    let existing = "";
    try {
      const fh = await nodeDir.getFileHandle("notes.txt");
      existing = await (await fh.getFile()).text();
    } catch {
      existing = "";
    }
    if (existing.trim() !== "") continue;
    const fh = await nodeDir.getFileHandle("notes.txt", { create: true });
    const w = await fh.createWritable();
    await w.write(text);
    await w.close();
  }
}

async function ensureInitialPositions(projectDir: DirHandle): Promise<void> {
  let positions: Record<string, [number, number]> = {};
  try {
    const fileHandle = await projectDir.getFileHandle("nodes.json");
    const file = await fileHandle.getFile();
    const text = await file.text();
    if (text.trim() !== "") positions = JSON.parse(text) as Record<string, [number, number]>;
  } catch {
    positions = {};
  }
  let mutated = false;
  const initial: Record<string, [number, number]> = { ...RESERVED_POSITIONS, ...EXAMPLE_POSITIONS };
  for (const [segment, pos] of Object.entries(initial)) {
    if (!(segment in positions)) {
      positions[segment] = pos;
      mutated = true;
    }
  }
  if (!mutated) return;
  const fileHandle = await projectDir.getFileHandle("nodes.json", { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(JSON.stringify(positions, null, 2) + "\n");
  await writable.close();
}

export function celsBySegment(state: State, segmentName: string): Cel[] {
  const out: Cel[] = [];
  for (const cel of state.Cels.values()) {
    if (cel.segment === segmentName) out.push(cel);
  }
  out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return out;
}

export async function persistAllSegments(projectDir: DirHandle, state: State): Promise<void> {
  await snapshotAllSegments(projectDir, state);
}

async function loadUserSegments(projectDir: DirHandle): Promise<Record<string, DehydratedCel>[]> {
  const nodesRoot = await projectDir.getDirectoryHandle("nodes", { create: true });
  const segments: Record<string, DehydratedCel>[] = [];
  for await (const [name, handle] of nodesRoot.entries()) {
    if (handle.kind !== "directory") continue;
    if (RESERVED_SEGMENTS.includes(name)) continue;
    const cels = await readDataJson(handle as DirHandle);
    if (cels !== null && Object.keys(cels).length > 0) segments.push(cels);
  }
  return segments;
}

async function snapshotAllSegments(projectDir: DirHandle, state: State): Promise<void> {
  const grouped = new Map<string, Record<string, DehydratedCel>>();
  for (const cel of state.Cels.values()) {
    const seg = cel.segment ?? "__unsegmented__";
    let bucket = grouped.get(seg);
    if (bucket === undefined) {
      bucket = {};
      grouped.set(seg, bucket);
    }
    bucket[cel.key] = dehydrate(cel);
  }

  for (const [segmentName, cels] of grouped) {
    await ensureSegmentFolder(projectDir, segmentName);
    await writeDataJson(projectDir, segmentName, cels);
  }
}

async function ensureSegmentFolder(projectDir: DirHandle, segmentName: string): Promise<void> {
  const nodesRoot = await projectDir.getDirectoryHandle("nodes", { create: true });
  let exists = false;
  try {
    await nodesRoot.getDirectoryHandle(segmentName);
    exists = true;
  } catch {
    exists = false;
  }
  if (exists) return;
  const reserved = RESERVED_SEGMENTS.includes(segmentName);
  await materializeNode(projectDir, {
    id: segmentName,
    title: segmentName,
    tags: reserved ? ["reserved"] : [],
  });
  if (reserved) {
    await saveNodeHidden(projectDir, segmentName, true);
  }
}

async function readDataJson(nodeDir: DirHandle): Promise<Record<string, DehydratedCel> | null> {
  try {
    const fileHandle = await nodeDir.getFileHandle("data.json");
    const file = await fileHandle.getFile();
    const text = await file.text();
    if (text.trim() === "") return {};
    return JSON.parse(text) as Record<string, DehydratedCel>;
  } catch {
    return null;
  }
}

async function writeDataJson(
  projectDir: DirHandle,
  segmentName: string,
  cels: Record<string, DehydratedCel>,
): Promise<void> {
  const nodesRoot = await projectDir.getDirectoryHandle("nodes", { create: true });
  const nodeDir = await nodesRoot.getDirectoryHandle(segmentName, { create: true });
  const fileHandle = await nodeDir.getFileHandle("data.json", { create: true });
  const writable = await fileHandle.createWritable();
  const text = asciiEscape(JSON.stringify(cels, null, 2)) + "\n";
  await writable.write(text);
  await writable.close();
}

function dehydrate(cel: Cel): DehydratedCel {
  const out: DehydratedCel = {
    key: cel.key,
    segment: cel.segment ?? "__unsegmented__",
  };
  if (cel.v !== undefined) out.v = cel.v;
  if (cel.children && cel.children.length > 0) out.children = [...cel.children];
  if (cel.tags) out.tags = [...cel.tags];
  if (cel.schema) out.schema = cel.schema;
  if (cel.name) out.name = cel.name;
  if (cel.description) out.description = cel.description;
  if (cel.metadata) out.metadata = { ...cel.metadata };
  if (cel.readOnly) out.readOnly = cel.readOnly;
  if (cel.l) out.l = cel.l;
  if (cel.inputMap) out.inputMap = { ...cel.inputMap };
  if (cel.f) out.f = cel.f;
  if (cel.dynamic) out.dynamic = cel.dynamic;
  if (cel.wave !== undefined) out.wave = cel.wave;
  if (cel.prevDepth !== undefined) out.prevDepth = cel.prevDepth;
  return out;
}

function asciiEscape(s: string): string {
  return s.replace(/[-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}
