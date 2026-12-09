import { createWorkspaceFfmpeg } from "@/utils/ffmpeg";
import type { FfprobeData } from "@toonflow/ffmpeg/types";
import { readFile, writeAtomic } from "@toonflow/file";
import { z } from "zod";
import { videoDurations, type MediaGenerationRequest, type MediaModel, type QuestionContext } from "@toonflow/tools-scaffold/runtime";
import { lockWorkspaceFiles, resolveWorkspacePath } from "@/utils/workspace/files";
import { listMediaModels } from "@/utils/media/generation";
import { currentTenant } from "@/utils/tenant";
import { cloud } from "@/lib/cloud";
import { selectedMultiShotCapability } from "@/utils/media/shotCapabilities";

const qualitySchema = z.strictObject({ kind: z.enum(["image", "video"]), providerId: z.string().min(1), modelId: z.string().min(1), value: z.string().min(1).max(64) });
const preferencesSchema = z.array(qualitySchema).max(200);
const ratioSchema = z.string().regex(/^[1-9]\d{0,3}:[1-9]\d{0,3}$/).or(z.literal(""));
const aspectPreferencesSchema = z.strictObject({ imageRatio: ratioSchema.optional(), videoRatio: ratioSchema.optional() });

const generationShotSchema = z.strictObject({
  editId: z.string().trim().min(1).max(120),
  paragraphId: z.string().trim().min(1).max(120),
  sceneId: z.string().trim().min(1).max(120),
  duration: z.number().finite().positive().max(3600),
  description: z.string().trim().min(1).max(4000),
  transition: z.enum(["continuous", "cut"]),
  canSplitAfter: z.boolean().describe("此处完整动作和原句已结束，可安全分段；不能在对白或接触动作中间拆开"),
  splitBefore: z.string().trim().min(1).max(500).optional(),
  isolateReason: z.string().trim().min(1).max(500).optional(),
});

/**
 * 解析常规多镜叙事的默认合段甜区软上限（与模型硬上限分离）：
 * 长视频模型拉满 30s/45s 易出现尾段漂移、切点错位与高返工成本；
 * 一镜到底、不可拆完整乐段或用户明确指定 preferLongTake 时自动放开至模型硬上限。
 */
export function recommendedSegmentCap(modelId: string, maximum: number) {
  if (maximum <= 15) return maximum;
  if (/(?:^|[/_-])(?:flash|lite|turbo|fast)(?:$|[/_-])/i.test(modelId)) return Math.min(maximum, 15);
  if (/(?:^|[/_-])happy[-_]?wan(?:$|[/_-])/i.test(modelId)) return Math.min(maximum, 25);
  return Math.min(maximum, 20);
}

/** ACT: 只合并导演标明可兼容的连续段落，不凭文字猜换场、动作风险或模型切镜能力。 */
export function planVideoSegments(
  shots: z.infer<typeof generationShotSchema>[],
  supportedDurations: number[],
  multiShotState: "supported" | "unsupported" | "unknown" = "unknown",
  singleTake = false,
  options: { preferredMax?: number; preferLongTake?: boolean } = {},
) {
  const durations = [...new Set(supportedDurations.filter(value => Number.isFinite(value) && value > 0))].sort((a, b) => a - b);
  const maximum = durations.at(-1) ?? 0;
  const preferredCap = singleTake || options.preferLongTake ? maximum : Math.min(maximum, options.preferredMax ?? maximum);
  const segments: { duration: number; generationDuration: number; durationReason?: string; handles: number; splitReason: string; timeline: { editId: string; start: number; end: number; description: string; transition: "continuous" | "cut" }[] }[] = [];
  const issues: string[] = [];
  if (!maximum) return { segments, editShotCount: shots.length, generationCallCount: 0, issues: ["当前分辨率没有可用生成时长"] };
  if (new Set(shots.map(shot => shot.editId)).size !== shots.length) return { segments, editShotCount: shots.length, generationCallCount: 0, issues: ["剪辑镜号 editId 不能重复"] };
  const boundary = (index: number) => {
    const left = shots[index - 1], right = shots[index];
    if (!left || !right) return "段落结束";
    if (right.splitBefore) return right.splitBefore;
    if (left.isolateReason || right.isolateReason) return left.isolateReason ?? right.isolateReason!;
    if (left.sceneId !== right.sceneId) return "场景变化";
    if (left.paragraphId !== right.paragraphId) return "完整剧情段落边界";
    if (right.transition === "cut" && (singleTake || multiShotState !== "supported")) return singleTake ? "要求一镜到底" : multiShotState === "unsupported" ? "已核验当前模式不支持内部切镜" : "内部切镜能力未知，按安全边界分段";
    return "";
  };
  let start = 0;
  while (start < shots.length) {
    let cap = preferredCap;
    let end = start, total = 0;
    const fill = (limit: number) => {
      end = start;
      total = 0;
      while (end < shots.length && (end === start || !boundary(end)) && Math.round((total + shots[end]!.duration) * 1e6) / 1e6 <= limit) {
        total = Math.round((total + shots[end]!.duration) * 1e6) / 1e6;
        end++;
      }
      while (end > start && end < shots.length && !shots[end - 1]!.canSplitAfter) end--;
    };
    fill(cap);
    // 单个不可拆分的完整动作或对白单元若超过默认甜区但仍在硬上限内，自动放宽本次窗口至硬上限。
    if (end === start && cap < maximum) {
      cap = maximum;
      fill(cap);
    }
    const splitReason = end === shots.length ? "段落结束" : boundary(end) || (cap < maximum ? `默认甜区时长上限 ${cap} 秒` : "模型当前分辨率时长上限");
    if (end === start) {
      issues.push(`${shots[start]!.editId} 起的完整动作或对白无法在 ${maximum} 秒内安全分段，请重排覆盖或选择支持所需时长的模型`);
      break;
    }
    let offset = 0;
    const timeline = shots.slice(start, end).map((shot, index) => {
      const from = offset;
      offset = Math.round((offset + shot.duration) * 1e6) / 1e6;
      return { editId: shot.editId, start: from, end: offset, description: shot.description, transition: index ? shot.transition : "continuous" as const };
    });
    // ACT: 紧贴实际剧情时长（≥8 秒预留 1 秒剪辑余量）向上取最近合法档位，避免 12 秒戏硬拉满 30/45 秒浪费算力并诱发尾段漂移。
    const ideal = Math.min(cap, offset >= 8 ? Math.round((offset + 1) * 1e6) / 1e6 : offset);
    const generationDuration = durations.find(value => value >= ideal) ?? durations.find(value => value >= offset) ?? maximum;
    const shortReason = shots[start]!.isolateReason || (generationDuration < Math.min(preferredCap, 10) ? (end < shots.length ? splitReason : start > 0 ? "全片最后收尾段，保留完整动作和对白" : "完整剧情段落本身较短，不强行拉长动作凑时长") : "");
    segments.push({ duration: offset, generationDuration, ...(shortReason ? { durationReason: shortReason } : {}), handles: Math.max(0, Math.round((generationDuration - offset) * 1e6) / 1e6), splitReason, timeline });
    start = end;
  }
  if (singleTake && segments.length > 1) issues.push("一镜到底不能拆成多次生成，请保留原方案并解决时长或输入限制");
  const researchRequired = multiShotState !== "supported" && multiShotState !== "unsupported" && segments.some(segment => segment.timeline.some((beat, index) => index > 0 && beat.transition === "cut"));
  if (researchRequired) issues.push("内部切镜能力未知且无法安全分段，请调整动作或对白安排，或核验实际模型能力后重规划");
  return { segments, editShotCount: shots.length, generationCallCount: segments.length, researchRequired, issues };
}

export async function readMediaAspect(directory: string) {
  const { path } = await resolveWorkspacePath(directory, "mediaPreferences.json", true);
  const content = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error; });
  return content === null ? {} : aspectPreferencesSchema.parse(JSON.parse(content));
}

export function qualityOptions(model: MediaModel) {
  return [...new Set(model.type === "image" ? model.imageSizes ?? [] : model.durationResolutionMap?.flatMap(rule => rule.resolution) ?? [])];
}

export async function readMediaQuality(directory: string) {
  const { path } = await resolveWorkspacePath(directory, "mediaQuality.json", true);
  const content = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error; });
  return { path, content, preferences: content === null ? [] : preferencesSchema.parse(JSON.parse(content)) };
}

/** 只读预检：先暴露整批缺项和单段上限，再组织一次具体确认；不入队、不改模型。 */
export async function planMediaGeneration(directory: string, input: unknown) {
  const { requests } = z.strictObject({ requests: z.array(z.strictObject({
    kind: z.enum(["image", "video"]), count: z.number().int().min(1).max(100),
    quality: z.string().min(1).max(64).optional(), duration: z.number().finite().positive().max(3600).optional(),
    durationReason: z.string().trim().min(3).max(500).optional(),
    mode: z.union([z.string().min(1).max(100), z.array(z.string().regex(/^(image|video|audio)Reference:\d+$/)).min(1).max(3)]).optional(),
    referenceCount: z.number().int().min(0).max(100).optional(), singleTake: z.boolean().optional(),
    preferLongTake: z.boolean().optional().describe("用户明确要求单次出 30s/45s 长段或连续 MV 乐段时设为 true，放开至模型硬上限"),
    shots: z.array(generationShotSchema).min(1).max(400).optional(),
  })).min(1).max(60) }).parse(input);
  const [models, saved] = await Promise.all([listMediaModels(), readMediaQuality(directory)]);
  const plans = requests.map(request => {
    const model = models.find(item => item.type === request.kind && !item.lipSync);
    if (!model) return { ...request, ready: false, issues: ["当前没有可用的已选模型，先合并说明所需模型与规格，不能自行换模型"] };
    const options = qualityOptions(model);
    const quality = request.quality ?? saved.preferences.find(item => item.kind === request.kind && item.providerId === model.providerId && item.modelId === model.modelId)?.value ?? (options.length === 1 ? options[0] : undefined);
    const durations = videoDurations(model, quality);
    const maxDuration = durations.at(-1) ?? 0;
    const recommendedCap = request.kind === "video" && maxDuration ? recommendedSegmentCap(model.modelId, maxDuration) : maxDuration;
    const defaultDuration = request.singleTake || request.preferLongTake ? maxDuration : (durations.filter(value => value <= recommendedCap).at(-1) ?? maxDuration);
    const duration = request.kind === "video" && !request.shots ? request.duration ?? defaultDuration : request.duration;
    const modes = Array.isArray(model.mode) ? model.mode : [];
    const mode = request.mode ?? (modes.length === 1 && typeof modes[0] === "string" ? modes[0] : undefined);
    const multiShotCapability = selectedMultiShotCapability(model, mode);
    const requiredReferenceCount = mode === "startEndRequired" ? 2 : mode === "singleImage" || mode === "multiReference" ? 1 : 0;
    const issues: string[] = [];
    if (request.kind === "video" && mode === undefined) issues.push("先指定当前模型的实际生成模式，内部切镜能力不能跨模式继承");
    if (request.mode && !modes.some(item => JSON.stringify(item) === JSON.stringify(request.mode))) issues.push("所需输入模式未受当前模型明确支持，先核对参考条件，不能到生成后再要求改模型");
    if (requiredReferenceCount && (request.referenceCount ?? 0) < requiredReferenceCount) issues.push(`当前模式至少需要${requiredReferenceCount}张实际参考图，先核对已有素材或把缺图制作纳入同一批方案；不能只确认额度后再发现输入不足`);
    if (!quality && options.length > 1) issues.push("精度尚未确定；用户已指定时直接保存，否则纳入本批方案一次询问");
    if (quality && options.length && !options.includes(quality)) issues.push("所选精度不受当前模型支持，不会自动降级");
    if (request.shots && (request.kind !== "video" || request.duration !== undefined)) issues.push("分段规划只用于视频，使用 shots 各镜时长，不同时指定整段 duration");
    const segmentPlan = request.kind === "video" && request.shots && quality && options.includes(quality)
      ? planVideoSegments(request.shots, durations, multiShotCapability?.state ?? "unknown", request.singleTake, { preferredMax: recommendedCap, preferLongTake: request.preferLongTake }) : undefined;
    if (request.kind === "video" && request.shots && !segmentPlan) issues.push("先确定当前模型有效分辨率，再按该分辨率的实际时长规划生成段");
    if (segmentPlan) issues.push(...segmentPlan.issues);
    if (request.kind === "video" && !request.shots && (!duration || !durations.includes(duration))) issues.push(request.singleTake
      ? "所需一镜到底时长未受当前模型明确支持；保留长镜头方案，不自动切成短段或把拼接冒充一镜到底"
      : "生成段时长尚未确定或不受当前规格支持；按动作单元规划素材与剪辑，不按上限机械均分");
    const shortFloor = Math.min(recommendedCap, 10);
    if (request.kind === "video" && duration && duration < shortFloor && !request.durationReason) issues.push(`当前模型推荐按完整剧情段落合段（默认甜区上限 ${recommendedCap} 秒，硬上限 ${maxDuration} 秒）；使用 ${duration} 秒短段须填写 durationReason 的具体依据`);
    return { ...request, duration, mode, requiredReferenceCount, providerId: model.providerId, modelId: model.modelId, quality, qualityOptions: options, supportedDurations: durations,
      recommendedMaxDuration: recommendedCap || null, maxSingleGenerationDuration: maxDuration || null, modes: model.mode, audio: model.audio, segmentPlan,
      multiShotCapability, research: segmentPlan?.researchRequired ? multiShotCapability?.research ?? { query: `${model.providerId} ${model.modelId} official API multi-shot`, instruction: "先确定实际生成模式并读取官方资料；不能提交助手声明替代正式能力记录" } : undefined,
      nextAction: segmentPlan?.researchRequired ? "research" : issues.length ? "resolveIssues" : "compile",
      generationCallCount: segmentPlan ? segmentPlan.generationCallCount * request.count : request.count,
      ready: issues.length === 0, issues };
  });
  return { ready: plans.every(plan => plan.ready), plans, generated: false,
    note: "本地只读能力预检，不代表参考齐备、已获生成授权或画质通过。先核对实际模式和参考输入，再compile；已授权范围无需重问，缺项集中呈现，真正新增消耗才确认。" };
}

function checkPermission() {
  const tenant = currentTenant();
  if (!tenant) return;
  const member = cloud()?.dbGet("SELECT m.role FROM workspace_members m JOIN users u ON u.id=m.user_id JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=? AND m.user_id=? AND u.status='active' AND u.deleted_at IS NULL AND w.deleted_at IS NULL", tenant.workspaceId, tenant.userId);
  if (!member || member.role === "VIEWER") throw new Error("无权修改项目生成精度");
}

export async function saveMediaQuality(directory: string, input: unknown, previous?: string | null, signal?: AbortSignal) {
  signal?.throwIfAborted();
  checkPermission();
  const choice = qualitySchema.parse(input);
  const model = (await listMediaModels()).find(model => model.type === choice.kind && model.providerId === choice.providerId && model.modelId === choice.modelId);
  if (!model || !qualityOptions(model).includes(choice.value)) throw new Error("当前选定模型不支持此精度，请查询实际规格后重新选择");
  const { path } = await readMediaQuality(directory);
  const release = lockWorkspaceFiles([path]);
  try {
    const saved = await readMediaQuality(directory);
    if (previous !== undefined && saved.content !== previous) throw new Error("项目精度已在其他操作中改变，本次未覆盖");
    const preferences = saved.preferences.filter(item => item.kind !== choice.kind || item.providerId !== choice.providerId || item.modelId !== choice.modelId).concat(choice);
    preferencesSchema.parse(preferences);
    checkPermission();
    signal?.throwIfAborted();
    await writeAtomic(path, JSON.stringify(preferences, null, 2), { exclusive: saved.content === null });
    return { applied: true, preference: choice, answer: "精度已保存到当前项目，后续使用此模型时沿用，无需再次确认" };
  } finally { release(); }
}

export async function requestMediaQuality(directory: string, toolCallId: string, input: { data: Record<string, unknown>; reconsider?: boolean }, question: QuestionContext, signal?: AbortSignal) {
  checkPermission();
  const { kind } = z.strictObject({ kind: z.enum(["image", "video"]) }).parse(input.data);
  const model = (await listMediaModels()).find(model => model.type === kind && !model.lipSync);
  if (!model) throw new Error("请先在聊天中选择可用的生成模型");
  const options = qualityOptions(model);
  if (!options.length) throw new Error("此模型未提供可选精度，不能假定支持 2K 或 4K");
  const saved = await readMediaQuality(directory);
  const previous = saved.preferences.find(item => item.kind === kind && item.providerId === model.providerId && item.modelId === model.modelId);
  if (!input.reconsider && previous && options.includes(previous.value)) return { applied: true, preference: previous, answer: "沿用已选精度，无需重复确认" };
  const request = { title: kind === "image" ? "选择图片精度" : "选择视频分辨率", question: `${model.providerLabel} · ${model.label}。选择后用于当前项目；较高分辨率可能增加算力消耗。${kind === "video" ? "具体时长须与所选分辨率匹配。" : "多格图的精度指整张图片，拆格后每格像素会减少。"}`, options: options.concat("暂不决定") };
  const response = await question.ask(toolCallId, request, signal);
  signal?.throwIfAborted();
  if (response.requestedChanges || response.skipped || !options.includes(response.answer)) return { ...request, ...response, applied: false };
  return { ...request, ...await saveMediaQuality(directory, { kind, providerId: model.providerId, modelId: model.modelId, value: response.answer }, saved.content, signal) };
}

/** ACT: 按项目和模型记忆精度；单次明确传入的规格优先，队列保存解析后的快照。 */
export async function applyMediaQuality(directory: string, kind: "image" | "video" | "audio", request: MediaGenerationRequest, model: MediaModel) {
  if (kind === "audio") return request;
  if (kind === "video" && request.generateAudio === true && !model.audio) throw new Error("当前模型未声明生成声音能力，不能静默忽略 generateAudio；此次未提交生成");
  const editing = kind === "video" && model.videoTask === "edit";
  if (editing && (request.shotId || request.storyboard || request.firstFrame || request.lastFrame || request.images?.length || request.audios?.length || request.videos?.length !== 1)) throw Object.assign(new Error("视频编辑仅接受一段原片与文字，请使用独立素材并移除分镜、首尾帧和其他媒体参考"), { status: 400 });
  const aspect = editing ? undefined : (await readMediaAspect(directory))[kind === "image" ? "imageRatio" : "videoRatio"];
  if (aspect && request.ratio) {
    const [width, height] = aspect.split(":").map(Number);
    const [requestedWidth, requestedHeight] = request.ratio.split(":").map(Number);
    if (width * requestedHeight !== height * requestedWidth) throw new Error(`项目已选 ${aspect}，本次请求却为 ${request.ratio}；请沿用项目画幅。确需改画幅时先明确更新项目 mediaPreferences.json，此次未提交生成`);
  }
  // 专用口型只核验原片，比例不作为重绘参数发送。
  if (model.lipSync) return request;
  request = { ...request, ratio: editing ? undefined : aspect || request.ratio };
  const field = kind === "image" ? "size" : "resolution";
  const saved = (await readMediaQuality(directory)).preferences.find(item => item.kind === kind && item.providerId === request.providerId && item.modelId === request.modelId);
  const options = qualityOptions(model);
  const value = request[field] ?? saved?.value ?? (options.length === 1 ? options[0] : undefined);
  if (!value && options.length > 1) throw new Error(`尚未选择${kind === "image" ? "图片精度" : "视频分辨率"}，请用 requestProductionDecision(selectQuality) 在聊天中选择；用户已明确指定时用 productionSpec(setQuality) 保存。此次未提交生成。`);
  if (value && options.length && !options.includes(value)) throw new Error(`所选精度 ${value} 不受当前模型支持，可选：${options.join("、")}。未提交生成，不会静默降级。`);
  const pixels = kind === "image" && value ? /^(\d+)[x*](\d+)$/.exec(value) : null;
  const ratio = request.ratio?.split(":").map(Number);
  if (pixels && ratio?.length === 2 && Number(pixels[1]) * ratio[1]! !== Number(pixels[2]) * ratio[0]!) throw new Error(`图片尺寸 ${value} 与画幅 ${request.ratio} 不一致，请选择匹配规格，不会自动改变用户选择`);
  if (kind === "image" && request.ratio && model.imageRatios?.length && !model.imageRatios.includes(request.ratio) && !pixels) throw new Error(`当前模型不支持图片画幅 ${request.ratio}；不会回退到默认比例，此次未提交生成`);
  if (editing) {
    const source = await resolveWorkspacePath(directory, request.videos![0]!.path);
    const ffmpeg = await createWorkspaceFfmpeg(directory, undefined, true);
    const probe = await new Promise<FfprobeData>((resolve, reject) => ffmpeg.ffprobe(source.path, (error, data) => error ? reject(error) : resolve(data)));
    const stream = probe.streams.find(item => item.codec_type === "video");
    const duration = Number(probe.format.duration);
    if (!stream?.width || !stream.height || !Number.isFinite(duration) || duration <= 0) throw new Error("无法读取原片的真实时长与画幅");
    return { ...request, resolution: value, duration, ratio: `${stream.width}:${stream.height}`, durationReason: "视频编辑继承已核验原片时长" };
  }
  if (kind === "video") {
    const durations = videoDurations(model, value);
    const maximum = durations.at(-1);
    if (maximum) {
      const recommendedCap = recommendedSegmentCap(model.modelId, maximum);
      const defaultDuration = durations.filter(item => item <= recommendedCap).at(-1) ?? maximum;
      const shortFloor = Math.min(recommendedCap, 10);
      const duration = request.duration ?? defaultDuration;
      if (duration < shortFloor && !request.durationReason?.trim()) throw new Error(`当前分辨率推荐按完整剧情段落合段（默认甜区上限 ${recommendedCap} 秒，硬上限 ${maximum} 秒）；${duration} 秒短段须在 durationReason 写明用户指定、段落收尾或必要拆分/修复依据。正式镜头先同步 generationDuration 与完整执行时间线，此次未提交生成`);
      request = { ...request, duration };
    }
  }
  if (kind === "video" && value && request.duration !== undefined && model.durationResolutionMap?.length && !model.durationResolutionMap.some(rule => rule.resolution.includes(value) && rule.duration.includes(request.duration!))) throw new Error(`视频 ${value} 不支持 ${request.duration} 秒，请保持所选精度并调整时长，或由用户改选精度`);
  return value ? { ...request, [field]: value } : request;
}
