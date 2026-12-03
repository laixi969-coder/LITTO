import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Rule } from "@form-create/element-ui";
import type { FfmpegFactory } from "@toonflow/ffmpeg/types";
import type { Stats } from "@toonflow/file";
import { z } from "zod";
import type { ReferenceViews } from "./imageView";
export * from "./imageView";
import type { VisualModifiers } from "./visualModifiers";
export * from "./visualModifiers";
import type { VideoStoryboard } from "./videoStoryboard";
export * from "./videoStoryboard";
import type { CameraTrajectory } from "@toonflow/providers";
export type { CameraTrajectory } from "@toonflow/providers";

const cameraPoseSchema = z.array(z.number().finite().min(-10000).max(10000)).length(12).refine(pose => {
  if (pose.length !== 12) return false;
  const dot = (a: number, b: number) => [0, 1, 2].reduce((sum, i) => sum + pose[a * 4 + i]! * pose[b * 4 + i]!, 0);
  const determinant = pose[0]! * (pose[5]! * pose[10]! - pose[6]! * pose[9]!) - pose[1]! * (pose[4]! * pose[10]! - pose[6]! * pose[8]!) + pose[2]! * (pose[4]! * pose[9]! - pose[5]! * pose[8]!);
  return [0, 1, 2].every(a => [0, 1, 2].every(b => Math.abs(dot(a, b) - Number(a === b)) < 0.001)) && Math.abs(determinant - 1) < 0.001;
}, "相机旋转必须正交且为右手系，不接受缩放或镜像");
export const cameraTrajectorySchema = z.strictObject({
  version: z.literal(1), coordinateSystem: z.literal("opencvRelative"), fps: z.literal(24),
  translationScale: z.number().finite().positive().max(100),
  frames: z.array(z.strictObject({ pose: cameraPoseSchema, fov: z.number().finite().min(10).max(120) })).min(2).max(121),
}).refine(value => value.frames.length > 0 && value.frames[0]!.pose.every((n, i) => Math.abs(n - ([0, 5, 10].includes(i) ? 1 : 0)) < 0.0001), "相对轨迹首帧必须为单位变换");

export type { ToolDefinition } from "@earendil-works/pi-coding-agent";
export type { FfmpegFactory, FfmpegCommand, FfprobeData } from "@toonflow/ffmpeg/types";

export const toolNameSchema = z.string().max(96).regex(/^[a-z][a-zA-Z0-9]*$/);
export const toolMetadataSchema = z.object({
  name: toolNameSchema,
  version: z.string().trim().min(1).max(100).default(""),
  displayName: z.string().trim().min(1).max(100),
  description: z.string().max(2000),
  prompt: z.string().max(20000).default(""),
  readme: z.string().max(200000).default(""),
  components: z.array(z.string().max(96).regex(/^[a-z][a-zA-Z0-9_]*$/)).max(100)
    .refine(names => new Set(names).size === names.length, "工具组件名称不能重复").default([]),
  author: z.string().max(100),
  github: z.string().refine(value => !value || (URL.canParse(value) && new URL(value).origin === "https://github.com" && !new URL(value).username && !new URL(value).password)),
  configRules: z.array(z.record(z.string(), z.json())).max(100),
});

export interface ToolMetadata {
  name: string;
  version?: string;
  displayName: string;
  description: string;
  prompt?: string;
  readme?: string;
  components?: string[];
  author: string;
  github: string;
  configRules: Rule[];
}

export interface NodeToolInfo {
  nodeId: string;
  name: `node:${string}`;
  nodeLabel?: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface NodeToolCall {
  nodeId: string;
  name: `node:${string}`;
  args: Record<string, unknown>;
}

export interface NodeToolsContext {
  readonly tools: NodeToolInfo[];
  readonly version: number;
  list(nodeIds: string[], names?: string[]): IterableIterator<NodeToolInfo>;
  call(request: NodeToolCall, signal?: AbortSignal): Promise<unknown>;
}

export interface CanvasToolCall {
  name: string;
  args: Record<string, unknown>;
}

export interface CanvasInfo {
  id: string;
  tools: NodeToolInfo[];
}

export interface CanvasContext extends CanvasInfo {
  getNodeLabel?(nodeId: string): string | undefined;
  call(request: CanvasToolCall, signal?: AbortSignal): Promise<unknown>;
}

export interface MultiShotCapability {
  providerId: string;
  modelId: string;
  mode: string | string[];
  state: "supported" | "unsupported" | "unknown";
  control: "prompt" | "none" | "unknown";
  providerVersion?: string;
  implementationRevision?: string;
  reviewedAt?: string;
  sources: { url: string; summary: string }[];
  reason: string;
  research?: { query: string; urls: string[]; instruction: string };
}

export type AudioPurpose = "speech" | "music" | "soundEffect";

export function supportsAudioPurpose(model: { audioTask?: unknown; audioTasks?: unknown }, purpose: AudioPurpose) {
  return (model.audioTask ?? "speech") === purpose || (Array.isArray(model.audioTasks) && model.audioTasks.includes(purpose));
}

export interface MediaModel {
  videoTask?: "edit";
  cameraTrajectory?: boolean;
  promptControl?: "imageAndCameraOnly";
  providerId: string;
  providerLabel: string;
  modelId: string;
  label: string;
  type: "image" | "video" | "audio";
  mode?: unknown;
  imageSizes?: string[];
  imageRatios?: string[];
  videoRatios?: string[];
  durationResolutionMap?: { duration: number[]; resolution: string[] }[];
  audio?: boolean | "optional";
  nativeDialogue?: boolean;
  /** 服务端受审阅能力表解析的只读记录；供应商自填字段和请求说明不能授权切镜。 */
  multiShotCapabilities?: MultiShotCapability[];
  voices?: { title: string; voice: string }[];
  audioParameterSchema?: Record<string, unknown>;
  speechInstructions?: boolean;
  audioTask?: AudioPurpose;
  audioTasks?: AudioPurpose[];
  audioInput?: "text" | "referenceVoice" | "video" | "mix";
  selectedForSpeech?: boolean;
  lipSync?: boolean;
}

export interface MediaReference {
  path: string;
  mimeType: string;
}

/** 剧本场号可能在不同集或修订中重复。 */
export const blockingScopeSchema = z.strictObject({
  sceneId: z.string().trim().min(1).max(128),
  sequenceId: z.string().trim().min(1).max(128).optional(),
  revisionId: z.string().trim().min(1).max(128).optional(),
});
export type BlockingScope = z.infer<typeof blockingScopeSchema>;

/** 镜头规格：把散文描述落成可执行字段，避免模型每次自己猜景别、运镜与光位。 */
export interface MediaShotSpec {
  shotSize?: string;
  lens?: string;
  cameraMove?: string;
  blocking?: string;
  action?: string;
  performance?: string;
  lighting?: string;
  startState?: string;
  endState?: string;
}

/** 当前分辨率的真实时长档位；不通过降低分辨率取得更长时长。 */
export function videoDurations(model: Pick<MediaModel, "durationResolutionMap">, resolution?: string) {
  return [...new Set((model.durationResolutionMap ?? []).filter(rule => !resolution || rule.resolution.includes(resolution)).flatMap(rule => rule.duration))]
    .filter(value => Number.isFinite(value) && value > 0).sort((left, right) => left - right);
}

export interface MediaGenerationRequest {
  storyboard?: VideoStoryboard;
  visualModifiers?: VisualModifiers;
  referenceViews?: ReferenceViews;
  /** 仅由服务端整镜口型流程创建；恢复任务时按私有制作记录核验。 */
  speechSegment?: { assemblyId: string; lineIndex: number; requestId: string };
  audioPurpose?: AudioPurpose | "narration";
  voiceLineId?: string;
  audioParameters?: Record<string, string | number | boolean>;
  purpose?: "asset" | "standalone" | "storyboard";
  blockingScope?: BlockingScope;
  shotSpec?: MediaShotSpec;
  cameraTrajectory?: CameraTrajectory;
  imageAndCameraOnly?: boolean;
  shotId?: string;
  localRepair?: { keyframeId: string; kind: "face_artifact" | "hand_artifact" | "anatomy_failure" | "plastic_surface"; target?: { assetId?: string; region: string }; note?: string };
  candidateDirection?: { pose: string; composition: string };
  productionFingerprint?: string;
  regenerationId?: string;
  providerId: string;
  modelId: string;
  prompt: string;
  /** 排除性描述；供应商不支持时如实降级，不假装已生效。 */
  negativePrompt?: string;
  /** 固定随机种子；同种子同参数可复现，用于同机位变体对照。 */
  seed?: number;
  outputDirectory?: string;
  outputName?: string;
  images?: MediaReference[];
  videos?: MediaReference[];
  audios?: MediaReference[];
  firstFrame?: MediaReference;
  lastFrame?: MediaReference;
  ratio?: string;
  size?: string;
  /** 图片画质档位，由供应商映射；与输出尺寸分别传递。 */
  quality?: string;
  resolution?: string;
  duration?: number;
  durationReason?: string;
  generateAudio?: boolean;
  voice?: string;
  instructions?: string;
  speed?: number;
  volume?: number;
  format?: string;
  sampleRate?: number;
  mode?: "singleImage" | "startEndRequired" | "endFrameOptional" | "startFrameOptional" | "text"
    | (`${"image" | "video" | "audio"}Reference:${number}`)[];
}

export interface GeneratedMedia {
  track?: string;
  path: string;
  mimeType: string;
  mediaType: "image" | "video" | "audio";
  duration?: number;
  timingWarning?: string;
}

export interface MediaContext {
  generateShots?: (kind: "image" | "video", requests: MediaGenerationRequest[], signal?: AbortSignal, onProgress?: (message: string) => void) => Promise<{ shotId: string; status: "success" | "blocked"; files?: GeneratedMedia[]; error?: string }[]>;
  production?(operation: string, data: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  requestKeyframeApproval?(toolCallId: string, keyframeIds: string[], signal?: AbortSignal): Promise<unknown>;
  requestProductionDecision?(toolCallId: string, input: { operation: string; data: Record<string, unknown>; reconsider?: boolean }, signal?: AbortSignal): Promise<unknown>;
  listModels(all?: boolean): Promise<MediaModel[]>;
  generateImage(request: MediaGenerationRequest, signal?: AbortSignal, onProgress?: (message: string) => void): Promise<GeneratedMedia[]>;
  generateVideo(request: MediaGenerationRequest, signal?: AbortSignal, onProgress?: (message: string) => void): Promise<GeneratedMedia[]>;
  generateAudio(request: MediaGenerationRequest, signal?: AbortSignal, onProgress?: (message: string) => void): Promise<GeneratedMedia[]>;
  /** 把已生成的镜头合成为一支片子：拼轨后统一调色与响度归一，供成片输出使用。 */
  compose?(request: { clips: string[]; output: string; grade?: { contrast?: number; saturation?: number; brightness?: number; grain?: number }; targetLufs?: number }, signal?: AbortSignal): Promise<{ path: string; duration: number; clips: number }>;
}

export interface QuestionField {
  field: string;
  title: string;
  type: "input" | "textarea" | "radio" | "checkbox" | "select" | "inputNumber" | "switch";
  required?: boolean;
  minSelected?: number;
  options?: string[];
  placeholder?: string;
}

export interface QuestionRequest {
  title: string;
  question: string;
  images?: { id: string; title: string; url: string }[];
  media?: { id: string; title: string; url: string; kind: "video" | "audio" }[];
  options?: string[];
  fields?: QuestionField[];
}

export interface QuestionAnswer {
  answer: string;
  values?: Record<string, string | number | boolean | string[]>;
  skipped?: boolean;
  requestedChanges?: boolean;
  editedContent?: boolean;
}

export type ToolCall = {
  id: string;
  name: string;
  args?: Record<string, unknown>;
  status: "running" | "success" | "error" | "interrupted";
  result?: string;
  question?: QuestionRequest & { callId: string };
};

export interface QuestionContext {
  decisionSource?: { kind: "agent"; taskId: string; reason?: string };
  autonomousDecisions?: boolean;
  ask(toolCallId: string, request: QuestionRequest, signal?: AbortSignal): Promise<QuestionAnswer>;
}

export type SkillScope = "workspace" | "global";
export type SkillLocation = { name: string; scope?: SkillScope; path?: string };
export type SkillDocument = { name: string; scope: SkillScope; path: string; content: string };

export interface SkillContext {
  list(scope?: SkillScope): { name: string; description: string; scope: SkillScope; filePath: string; disableModelInvocation: boolean }[];
  read(request: SkillLocation, signal?: AbortSignal): Promise<SkillDocument>;
  create(request: SkillLocation & { content: string }, signal?: AbortSignal): Promise<Omit<SkillDocument, "content">>;
  update(request: SkillLocation & { content: string }, signal?: AbortSignal): Promise<Omit<SkillDocument, "content">>;
}

export interface ToolFiles {
  readFile(path: string, readOnly?: boolean): Promise<Buffer>;
  access(path: string, readOnly?: boolean): Promise<void>;
  stat(path: string, readOnly?: boolean): Promise<Stats>;
  readdir(path: string, readOnly?: boolean): Promise<string[]>;
  detectImageMimeType(path: string, readOnly?: boolean): Promise<string | null>;
  writeFile(path: string, content: string | Uint8Array, exclusive?: boolean): Promise<void>;
  mkdir(path: string, recursive?: boolean): Promise<void>;
  rename(path: string, target: string): Promise<void>;
  remove(path: string, recursive?: boolean): Promise<void>;
  copyFile(path: string, target: string, exclusive?: boolean): Promise<void>;
}

export interface ToolContext {
  story?: {
    read(): Promise<unknown>;
    validateSources?(): Promise<void>;
    apply(expectedVersion: number, action: unknown): Promise<unknown>;
    requestApproval?(toolCallId: string, revisionId: string, signal?: AbortSignal): Promise<unknown>;
    requestDecision?(toolCallId: string, decision: unknown, signal?: AbortSignal): Promise<unknown>;
  };
  ffmpeg(signal?: AbortSignal): Promise<FfmpegFactory>;
  media?: MediaContext;
  canvas?: CanvasContext;
  question?: QuestionContext;
  skills?: SkillContext;
  cwd: string;
  config: Record<string, unknown>;
  files: ToolFiles;
  resolvePath(path: string, readOnly?: boolean): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  sdk: Pick<typeof import("@earendil-works/pi-coding-agent"),
    "defineTool" | "createReadToolDefinition" | "createWriteToolDefinition" |
    "createEditToolDefinition" | "createLsToolDefinition" | "detectSupportedImageMimeTypeFromFile">;
}

export interface ToolPlugin {
  validateConfig(config: Record<string, unknown>): Record<string, unknown>;
  createTools(context: ToolContext): ToolDefinition[] | Promise<ToolDefinition[]>;
}
