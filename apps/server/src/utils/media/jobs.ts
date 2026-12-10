import { basename, join } from "node:path";
import { compileVisualModifiers } from "@toonflow/tools-scaffold/runtime";
import { createHash } from "node:crypto";
import { mkdir, readFile, realpathSync } from "@toonflow/file";
import type { MediaGenerationRequest } from "@toonflow/tools-scaffold/runtime";
import { compactPhotographicBrief, microPhotographicCues, photographicVisualBrief, resolvePromptProfile, stylizedVisualBrief } from "@toonflow/tool-media-generation/runtime";
import type { ProviderTask } from "@toonflow/providers";
import type { GenRequest, GenResult } from "@/lib/cloud";
import { cloud } from "@/lib/cloud";
import { authEnabled, currentTenant, tenantStore } from "@/utils/tenant";
import { resolveWorkspaceDirectory } from "@/utils/workspace";
import { resolveWorkspacePath, writeWorkspaceFile } from "@/utils/workspace/files";
import { assertPromptPolicy, compileShotSpec, generateMediaDirect, listMediaModels, readReference, readSkinFinish, validateCameraRequest, withPhotographicBaseline, withHumanPerformance, prepareVisualModifiers, prepareVideoStoryboard } from "@/utils/media/generation";
import { assertMediaModelSelection, assertModelSelection, isSelectedModel, routeImageEditModel } from "@/utils/modelSelection";
import { applyMediaQuality } from "@/utils/media/quality";
import { assertMultiShotCapability } from "@/utils/media/shotCapabilities";
import { matchesAspect, mediaRatios } from "@toonflow/providers/aspect";
import { coverageGate } from "@/utils/media/coverage";
import { blockingAxisIssue, blockingLine, shotBlockingLookup } from "@/utils/media/blocking";
import { readCharacterContracts, sameSubject } from "@/utils/media/assetContract";
import { modelAccess } from "@/utils/modelAvailability";
import { validateSpeechInputs } from "@/utils/media/lipSync";
import { assertCurrentSpeechAudio } from "@/utils/media/voiceDecision";
import { isDirectorPrompt, isStylizedPrompt } from "@/utils/media/videoPrompt";
import { getConfiguredModel, streamAi } from "@/utils/ai";
import { selectedModel } from "@/utils/modelSelection";
import { recordTextUsage } from "@/utils/usage";

// ACT: 缓存同进程相同编译结果，最多 100 条；重启后重新编译，指纹不一致时拒绝旧请求而非重复生成。
const promptOptimizations = new Map<string, Promise<string>>();

function promptLimit(kind: "image" | "video", providerId: string, modelId: string, mode: MediaGenerationRequest["mode"], generateAudio?: boolean) {
  if (providerId === "tencentWand") {
    if (kind === "image") return 2000;
    if (modelId === "kling-video-v3" || modelId === "kling-video-v3-omni") return 3072;
    // ACT: V4 混合语言按比例计数；先按非英语上限保守处理，避免预览后因语言比例变化超限。
    if (modelId === "kling-video-v4") return 11000;
    if (["kling-video-v3-turbo", "kling-video-v2.6", "kling-video-v2.5-turbo", "kling-video-o1"].includes(modelId)) return 2500;
    if (["minimax-video-v2.3", "minimax-video-v2.3-fast"].includes(modelId)) return 2000;
    if (["minimax-video-h3", "minimax-video-h3-max"].includes(modelId)) return 7000;
    if (modelId.startsWith("pixverse-video-")) return 5000;
    if (modelId.startsWith("vidu-video-")) return Array.isArray(mode) && !(modelId === "vidu-video-q4-preview" || modelId === "vidu-video-q3-turbo" && generateAudio !== false) ? 2000 : 5000;
  }
  if (kind === "video" && providerId === "meta" && modelId === "MiniMax-H3") return 10000;
  if (kind === "video" && providerId === "apiMart" && modelId === "kling-v3") return 2500;
  if (kind === "video" && providerId === "atlasCloud" && modelId === "kwaivgi/kling-v3.0-std/image-to-video") return 2500;
  if (kind === "video" && providerId === "atlasCloud" && modelId.startsWith("sand-ai/magi-2/")) return 15000;
  if (kind === "video" && providerId === "atlasCloud" && modelId.startsWith("alibaba/happywan/")) return 20000;
  if (kind === "video" && providerId === "bailian" && /^happywan(?:-prime)?/.test(modelId)) return 20000;
  if (kind === "video" && providerId === "kling") return 2500;
  if (kind === "video" && providerId === "vidu") return 20000;
}

function stripConciseBoilerplate(prompt: string) {
  return prompt
    .replace(/^[ \t]*SKIN\s*[:：]\s*(?:clean|natural)[ \t]*\r?\n?/gim, "")
    .replace(/PHOTOGRAPHICBASELINE[\s\S]*?(?:\n\n|$)/g, "")
    .replace(/^HUMANPERFORMANCE:.*(?:\r?\n)?/gim, "")
    .replace(/^MOTIONTIMING:.*(?:\r?\n)?/gim, "")
    .replace(/^CONTINUITYCONTEXT:.*(?:\r?\n)?/gim, "")
    .replace(/^STYLEONLY:.*(?:\r?\n)?/gim, "")
    .replace(/^WARDROBELOCK.*(?:\r?\n)?/gim, "")
    .replace(/^[ \t]*【[^】]+】[ \t]*/gm, "")
    .replace(/^[ \t]*(?:SHOTSPEC|SUBJECT|ACTION|BLOCKING|CAMERA|LIGHTING|WORLD|LOOK|REPAIR|ERA|CAST|PERFORMANCE)\s*[:：]\s*/gim, "")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/**
 * 为 Midjourney 等短注意力视觉模型蒸馏精炼英文自然句（图 25–45 词，图生视频 15–30 词）。
 * 已是简洁纯英文短句时原样放行；无对话模型时回退确定性去噪，超过 1024 硬上限仍明确报错。
 */
export async function distillConcisePrompt(
  directory: string,
  kind: "image" | "video",
  prompt: string,
  options: { hasReference?: boolean; stylized?: boolean } = {},
): Promise<{ prompt: string; distilled: boolean }> {
  const skinFinish = readSkinFinish(prompt);
  const stylized = options.stylized ?? isStylizedPrompt(prompt);
  const stripped = stripConciseBoilerplate(prompt);
  const hasCjk = /[\u4e00-\u9fff]/.test(stripped);
  const hasMarkup = /【[^】]+】|^[A-Z][A-Z0-9_ ]{2,}:/m.test(prompt);
  const sweetLimit = kind === "video" ? 180 : 260;
  if (!hasCjk && !hasMarkup && stripped.length > 0 && stripped.length <= sweetLimit) {
    return { prompt: stripped, distilled: false };
  }
  const choice = selectedModel("text");
  if (!choice) {
    if (!stripped || stripped.length > 1024) {
      throw Object.assign(new Error("Midjourney 提示词过长（上限 1024 字符，建议 15–45 英文词），请配置对话模型自动精简或手动缩减后重试；未提交生成"), { status: 400 });
    }
    return { prompt: stripped, distilled: stripped !== prompt };
  }
  const maxChars = kind === "video" ? 280 : 420;
  const microCues = !stylized && kind === "image" ? microPhotographicCues(skinFinish) : "";
  const key = createHash("sha256").update(JSON.stringify(["conciseVisual", directory, choice, kind, options.hasReference ?? false, stylized, skinFinish, stripped])).digest("hex");
  let pending = promptOptimizations.get(key);
  if (!pending) {
    pending = (async () => {
      const configured = getConfiguredModel(choice.providerId, choice.modelId);
      configured.model.maxOutputTokens = Math.min(configured.model.maxOutputTokens, 512);
      const systemPrompt = kind === "video"
        ? `You are a Midjourney v8.2 image-to-video prompt editor. Rewrite the input into 1-2 concise, concrete English sentences (15-30 words, max ${maxChars} characters) describing ONLY motion from the start frame: subject action, pacing, camera movement, and subtle environmental response. Never re-describe static face, hair, clothing, or room details already fixed in the start frame. Never include negative words (no, not, without, avoid, never), CLI flags (--ar, --v, --s), labels, quotes, or explanations. Output only the final prompt.`
        : `You are a Midjourney v8.2 prompt editor. Distill the input into 1-3 concise, concrete English sentences (25-45 words, max ${maxChars} characters). Put the main subject and pose/action FIRST, then setting/composition, concrete lighting/color palette, and lens/medium.${microCues ? ` For live-action realism, weave 2-3 physical surface cues near the end (e.g., ${microCues}).` : ""} Translate any negative constraints into positive visible facts. Never add invented characters, props, or text. Never include negative words (no, not, without, avoid, never), buzzwords (8K, masterpiece, hyperrealistic), CLI flags (--ar, --v, --s), section labels, JSON, or explanations. Output only the final prompt.`;
      const stream = streamAi(configured, {
        systemPrompt,
        messages: [{ role: "user", timestamp: Date.now(), content: [{ type: "text", text: stripped || prompt }] }],
      }, AbortSignal.timeout(60000));
      for await (const _event of stream) { /* 等待语言模型完成蒸馏 */ }
      const result = await stream.result();
      recordTextUsage({ ...result, provider: configured.providerId }, "prompt");
      if (result.stopReason !== "stop") throw new Error(result.errorMessage || "语言模型未完成 Midjourney 提示词精简");
      const concise = result.content.filter(part => part.type === "text").map(part => part.text).join("")
        .trim().replace(/^["'`]+|["'`]+$/g, "").replace(/\s+--[a-z]+\b[^\n]*/gi, "").replace(/\s+/g, " ").trim();
      if (!concise || concise.length > 1024 || concise.startsWith("```")) throw new Error("Midjourney 精简结果为空或超限");
      return concise;
    })();
    if (promptOptimizations.size >= 100) promptOptimizations.delete(promptOptimizations.keys().next().value!);
    promptOptimizations.set(key, pending);
    void pending.catch(() => { if (promptOptimizations.get(key) === pending) promptOptimizations.delete(key); });
  }
  try {
    return { prompt: await pending, distilled: true };
  } catch (cause) {
    if (stripped && stripped.length <= 1024) return { prompt: stripped, distilled: stripped !== prompt };
    throw Object.assign(new Error(`Midjourney 提示词精简失败：${cause instanceof Error ? cause.message : String(cause)}。请手动精简至 15–45 英文词后重试；未提交生成`), { status: 400 });
  }
}

export async function optimizeCompiledPrompt(directory: string, sections: Record<string, string>, prompt: string, negativePrompt: string | undefined, limit: number) {
  const isTimelineAv = "分镜与动作时间线" in sections;
  const suffix = negativePrompt ? `\n画面中不得出现：${negativePrompt}。` : "";
  if ((withPhotographicBaseline(prompt, undefined, isTimelineAv ? "compact" : "full") + suffix).length <= limit) return prompt;
  const protectedKeys = new Set(["duration", "creativeIntent", "dialogue", "action", "timeline", "motionTiming", "frameContinuity", "shotConnection", "continuityContext", "shotExecution", "startingFrame", "staging", "shotDesign", "performance", "camera", "lighting", "speechCoverage", "constraints", "lock", "forbiddenChanges", "repair", "selectedTechniques", "combatDesign", "audio", "objectInteraction", "blocking", "adDirection", "reference plan", "Reference binding", "Objective", "Immutable locks", "Target duration", "Timeline", "Audio direction", "Shot execution", "Avoid", "参考绑定", "总时长", "首帧与动态承接", "分镜与动作时间线", "声音设计", "核心锁定与限制"]);
  protectedKeys.add("humanPerformance");
  protectedKeys.add("spatialLandmarks");
  protectedKeys.add("空间走位");
  protectedKeys.add("visualModifiers");
  const baseline = isStylizedPrompt(prompt)
    ? (isTimelineAv ? `成像基底：${stylizedVisualBrief}` : `MEDIUM: ${stylizedVisualBrief}`)
    : (isTimelineAv ? `成像基底：${compactPhotographicBrief}` : `PHOTOGRAPHICBASELINE: ${photographicVisualBrief}`);
  // ACT: 优先原文保留已写明的质感与参考职责；空间不足时仍交给视觉背景压缩，避免仅因保护项过长阻塞制作。
  for (const key of ["look", "realism", "opticalTexture", "appearance", "referenceIntent", "references"]) {
    const protectedLength = Object.entries(sections).filter(([name, value]) => value && (protectedKeys.has(name) || name === key)).reduce((sum, [name, value]) => sum + name.length + value.length + 3, 0);
    if (protectedLength + baseline.length + suffix.length + 350 <= limit) protectedKeys.add(key);
  }
  const essential = Object.entries(sections).filter(([key, value]) => value && protectedKeys.has(key)).map(([key, value]) => `${key.toUpperCase()}: ${value}`).join("\n");
  const budget = limit - [baseline, essential, suffix].join("\n").length - 32;
  if (budget < 100) throw new Error(`模型提示词上限 ${limit} 字符，保留动作、对白和关键约束后空间不足；请拆分镜头或精简规格。未提交生成。`);
  const choice = selectedModel("text");
  if (!choice) throw new Error(`提示词超过模型 ${limit} 字符上限，需要先配置对话模型才能自动精简；未提交生成。`);
  const source = Object.fromEntries(Object.entries(sections).filter(([key, value]) => value && !protectedKeys.has(key) && key.toLowerCase() !== "photographicbaseline"));
  const key = createHash("sha256").update(JSON.stringify([directory, choice, limit, baseline, essential, source, suffix])).digest("hex");
  let pending = promptOptimizations.get(key);
  if (!pending) {
    pending = (async () => {
      const configured = getConfiguredModel(choice.providerId, choice.modelId);
      // ACT: 只生成压缩后的视觉背景，最多请求4096 token；不直接申请模型配置的全量输出额度，截断仍由下方检查拒绝。
      configured.model.maxOutputTokens = Math.min(configured.model.maxOutputTokens, 4096, Math.max(1024, budget * 2));
      const stream = streamAi(configured, { systemPrompt: `你是电影提示词编辑。仅压缩输入的镜头背景和视觉设定，去重并合并同义表述，优先保留具体人物身份、服饰、光源与受光关系、肤色与材质响应、影调、参考用途及明确禁止事项。不能增加剧情、改变动作、对白或约束。只输出压缩后的正文，不要代码块或解释，最多 ${budget} 字符。`, messages: [{ role: "user", timestamp: Date.now(), content: [{ type: "text", text: JSON.stringify(source) }] }] }, AbortSignal.timeout(90000));
      for await (const _event of stream) { /* 等待语言模型完成精简 */ }
      const result = await stream.result();
      recordTextUsage({ ...result, provider: configured.providerId }, "prompt");
      if (result.stopReason !== "stop") throw new Error(result.errorMessage || "语言模型未完成提示词精简");
      const compact = result.content.filter(part => part.type === "text").map(part => part.text).join("").trim();
      if (!compact || compact.length > budget || compact.startsWith("```")) throw new Error("自动精简结果为空或仍超出模型限制");
      return [baseline, essential, `VISUALCONTEXT: ${compact}`].filter(Boolean).join("\n");
    })();
    if (promptOptimizations.size >= 100) promptOptimizations.delete(promptOptimizations.keys().next().value!);
    promptOptimizations.set(key, pending);
    void pending.catch(() => { if (promptOptimizations.get(key) === pending) promptOptimizations.delete(key); });
  }
  try { return await pending; }
  catch (cause) { throw new Error(`自动精简失败：${cause instanceof Error ? cause.message : String(cause)}。请精简镜头规格或拆分镜头；未提交生成。`); }
}

export function workspaceProject(directory: string, create = true, medium?: string) {
  const tenant = currentTenant();
  const api = cloud();
  if (!tenant || !api) return undefined;
  directory = realpathSync(directory);
  // ACT: 单工作区按项目数 O(n) 兼容旧路径别名，并拒绝同一真实目录关联不同项目；规模增长时迁移为规范目录唯一索引。
  const links = api.dbAll("SELECT project_id,directory FROM workspace_project_links WHERE workspace_id=?", tenant.workspaceId).filter(row => {
    try { return realpathSync(row.directory) === directory; }
    catch (error) { if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return false; throw error; }
  }).filter(row => api.scoped(tenant.workspaceId).get("projects", row.project_id));
  if (new Set(links.map(row => row.project_id)).size > 1) throw Object.assign(new Error("同一工作目录关联了不同项目，请先修复项目关联，不能绕过原项目的制作校验"), { status: 409 });
  const link = links[0];
  if (link) return link.project_id as string;
  if (tenant.role === "VIEWER" || !create) return undefined;
  return api.linkWorkspaceProject(tenant.workspaceId, directory, basename(directory), medium);
}

export async function enqueueMedia(directory: string, kind: "image" | "video", request: MediaGenerationRequest, requestId: string, canvasTest = false) {
  if (request.purpose === "storyboard" && (kind !== "image" || request.shotId)) throw Object.assign(new Error("多格总览仅用于分镜规划，不绑定正式 shotId；正式镜头请独立生成高清关键帧"), { status: 400 });
  if (request.localRepair && (!request.shotId || kind !== "image")) throw Object.assign(new Error("精修须提供图像镜头 shotId"), { status: 400 });
  if (request.candidateDirection && (!request.shotId || kind !== "image" || request.localRepair)) throw Object.assign(new Error("系列变体仅支持普通镜头关键帧，不能与局部修改同时使用"), { status: 400 });
  if (!request.shotId && !request.storyboard && !request.referenceViews?.length && !request.visualModifiers && !request.prompt.trim()) throw Object.assign(new Error("独立素材须提供生成提示词"), { status: 400 });
  if (request.storyboard && (kind !== "video" || request.shotId)) throw Object.assign(new Error("正式镜头请先将分镜编排保存到镜头时间线并重新编译"), { status: 400 });
  await assertMediaModelSelection(kind, request, directory);
  const tenant = currentTenant();
  const api = cloud();
  if (!tenant || !api || tenant.role === "VIEWER") throw Object.assign(new Error("无权生成媒体"), { status: 403 });
  const linkedProjectId = workspaceProject(directory, false);
  if (!request.shotId && !request.purpose && linkedProjectId && api.scoped(tenant.workspaceId).list("shots", { projectId: linkedProjectId }).length) {
    throw Object.assign(new Error("当前项目已有正式镜头，请传 shotId 并先 compile 取得 productionFingerprint，以继承已采用的人物参考与共同质感。基础资产用 purpose=asset，明确独立的画面用 purpose=standalone。此次未提交生成。"), { status: 400 });
  }
  // 覆盖表判 block 的项目不放行视频生成：一镜塞三轮以上对白，成片里必然是「听见他的声音却一直看着另一个人」。
  if (kind === "video" && !request.shotId) {
    const blocked = await coverageGate(directory);
    if (blocked) throw Object.assign(new Error(`对白覆盖未通过：${blocked}`), { status: 400, retryable: false });
  }
  const production = request.shotId ? await prepareShot(directory, kind, request.shotId, request) : undefined;
  let speechSyncInputs: Awaited<ReturnType<typeof validateSpeechInputs>> | undefined;
  if (production && request.productionFingerprint !== production.fingerprint) throw Object.assign(new Error("提交参数或镜头规格与已预览版本不一致；请重新 compile 并完整复用返回的 request，保留画幅、精度和 productionFingerprint"), { status: 409 });
  // ACT: 正式镜头以当前规格和指纹为准，提示词由服务端编译，避免模型逐字复制长文本。
  if (production) request = production.request;
  else {
    // 独立素材先分流再取模型：尺寸、清晰度等参数要按真正执行的编辑模型计算。
    if (kind === "image") request = routeImageEditModel(request);
    const model = (await listMediaModels(true)).find(model => model.providerId === request.providerId && model.modelId === request.modelId && model.type === kind);
    if (!model) {
      // 余额不足会把整个供应商停用，模型随之从列表消失；这时报「类型不匹配」会让人去翻配置。
      const blocked = modelAccess("media", request.providerId, request.modelId).reason();
      if (blocked) throw Object.assign(new Error(`所选模型当前不可用：${blocked}。充值或修好后调 POST /api/providers/reenable 重新启用`), { status: 400, retryable: false });
      throw Object.assign(new Error("所选媒体模型不存在或类型不匹配"), { status: 400 });
    }
    request = await applyMediaQuality(directory, kind, request, model);
    request = prepareVideoStoryboard(prepareVisualModifiers(request, model), model);
    if (!request.prompt.trim()) throw Object.assign(new Error("独立素材须提供生成提示词或有效的工坊设置"), { status: 400 });
    if (kind === "video" && model.lipSync) speechSyncInputs = await validateSpeechInputs(directory, request);
    // 入队前编译镜头规格并按目标模型画像出口适配：让任务记录里的 compiled_prompt 与实际发送内容一致。
    const promptProfile = resolvePromptProfile(kind, request.modelId);
    const spec = isDirectorPrompt(request.prompt) ? "" : compileShotSpec(request.shotSpec);
    let prompt = spec ? `${spec}\n\n${request.prompt}` : request.prompt;
    const medium = linkedProjectId && api.scoped(tenant.workspaceId).list("worlds", { projectId: linkedProjectId })[0]?.realism;
    if (medium && isStylizedPrompt(prompt, medium) && !isStylizedPrompt(prompt)) {
      prompt = isDirectorPrompt(prompt) ? prompt.replace("【画面质感与光影】", `【画面质感与光影】\n${medium}`) : `画面媒介：${medium}\n${prompt}`;
    }
    if (promptProfile === "conciseVisual") {
      const distilled = await distillConcisePrompt(directory, kind, prompt, {
        hasReference: Boolean(request.firstFrame || request.images?.length),
        stylized: isStylizedPrompt(prompt, medium || ""),
      });
      prompt = distilled.prompt;
      if (prompt.length > 1024) throw Object.assign(new Error("Midjourney 提示词须为 1–1024 字符，未提交生成"), { status: 400 });
    } else if (promptProfile === "timelineAV") {
      prompt = withPhotographicBaseline(prompt, undefined, "compact");
    } else {
      prompt = withPhotographicBaseline(kind === "video" ? withHumanPerformance(prompt) : prompt);
    }
    request = { ...request, prompt };
  }
  const projectId = workspaceProject(directory)!;
  // 负面词与种子走独立字段，不拼进提示词正文：拼接后模型只会当作要绘制的文字内容。
  const compiled = production?.compiled;
  const { blockingScope, ...mediaRequest } = request;
  const merged = {
    ...mediaRequest,
    ...(production ? { prompt: compiled!.prompt } : {}),
    ...(compiled?.negativePrompt ? { negativePrompt: compiled!.negativePrompt } : {}),
  };
  const seed = request.seed ?? compiled?.seed;
  let assetReferenceFingerprint: string | undefined;
  if (!production && request.purpose === "asset") {
    const hash = createHash("sha256");
    let count = 0;
    for (const [references, type] of [[request.images ?? [], "image"], [request.videos ?? [], "video"], [request.audios ?? [], "audio"], [[request.firstFrame, request.lastFrame].filter((item): item is NonNullable<typeof item> => !!item), "image"]] as const) {
      for (const reference of references) {
        const content = await readReference(directory, reference, type);
        hash.update(JSON.stringify([type, content.mimeType, content.data]));
        count++;
      }
    }
    if (count) assetReferenceFingerprint = hash.digest("hex");
  }
  // 走位补位与跳轴闸门放在入队前：作者没写空间关系时按镜头号取走位板，跨轴先拦再花算力。
  // 正式镜头已在 compile 时冻结；独立素材在入队时冻结，执行时不再读取走位板；Midjourney 不前置追加走位长段。
  if (!production && merged.purpose !== "asset") {
    const axisError = await blockingAxisIssue(directory, merged.outputName, { scope: blockingScope });
    if (axisError) throw Object.assign(new Error(axisError), { status: 400, retryable: false });
    if (resolvePromptProfile(kind, merged.modelId) !== "conciseVisual" && !merged.prompt.includes("BLOCKING:")) {
      const blocking = await blockingLine(directory, merged.outputName, { scope: blockingScope });
      if (blocking) merged.prompt = `${blocking}\n\n${merged.prompt}`;
    }
  }
  assertPromptPolicy(merged as Parameters<typeof assertPromptPolicy>[0], kind, compiled?.inputs);
  return api.enqueueWorkspaceMedia({
    workspaceId: tenant.workspaceId,
    userId: tenant.userId,
    canvasTest,
    projectId,
    directory,
    kind,
    request: { ...merged, ...(speechSyncInputs ? { speechSyncInputs } : {}) },
    seed,
    requestId,
    assetReferenceFingerprint,
    production,
  });
}

export async function executeMediaJob(input: GenRequest): Promise<GenResult> {
  const api = cloud();
  const context = input.context;
  if (!api || !context || !["image", "video"].includes(input.kind)) throw new Error("工作区任务上下文无效");
  const member = api.dbGet(
    "SELECT u.id,u.email,u.is_admin,m.role FROM users u JOIN workspace_members m ON m.user_id=u.id JOIN workspaces w ON w.id=m.workspace_id WHERE u.id=? AND m.workspace_id=? AND u.status='active' AND u.deleted_at IS NULL AND w.deleted_at IS NULL",
    context.userId,
    context.workspaceId,
  );
  if (!member || member.role === "VIEWER") throw Object.assign(new Error("生成权限已失效"), { retryable: false, fallbackAllowed: false });
  const project = api.scoped(context.workspaceId).get("projects", context.projectId!);
  if (!project) throw Object.assign(new Error("项目已失效"), { retryable: false, fallbackAllowed: false });
  const [providerId, modelId] = JSON.parse(input.externalModelId) as [string, string];
  return tenantStore.run(
    { userId: member.id, email: member.email, isAdmin: !!member.is_admin, role: member.role, workspaceId: context.workspaceId },
    async () => {
      const linked = api.dbGet("SELECT directory FROM workspace_project_links WHERE workspace_id=? AND project_id=?", context.workspaceId, context.projectId);
      const local = !authEnabled() && linked?.directory === input.params.directory;
      const directory = await resolveWorkspaceDirectory(String(input.params.directory), local);
      if (workspaceProject(directory, false) !== context.projectId) throw new Error("工作目录与项目不匹配");
      const request = { ...input.params.request as MediaGenerationRequest };
      const recovery = input.params.remoteTask as ProviderTask | undefined;
      if (request.providerId !== providerId || request.modelId !== modelId) throw new Error("生成模型不匹配");
      if (!recovery && input.kind === "video" && input.params.fingerprint && request.shotId) {
        try {
          const shot = api.scoped(context.workspaceId).get("shots", request.shotId);
          if (!shot || shot.projectId !== context.projectId) throw new Error("生成镜头已失效");
          const currentModel = (await listMediaModels(true)).find(model => model.providerId === request.providerId && model.modelId === request.modelId && model.type === "video");
          if (!currentModel) throw new Error("生成模型已失效");
          assertMultiShotCapability(currentModel, request.mode, shot.camera?.design?.timeline ?? shot.musicVideo?.timeline);
          if (shot.creativeBrief?.dialogue?.lines?.length && input.params.specFingerprint !== api.shotFingerprint(api.scoped(context.workspaceId), shot.id)) throw new Error("排队后镜头或对白规划已改变，停止旧请求，不自动重新提交");
          api.assertSpeechPlan(api.scoped(context.workspaceId), shot);
          await assertCurrentSpeechAudio(directory, shot, input.signal);
        } catch (cause) { throw Object.assign(cause as Error, { retryable: false, fallbackAllowed: false }); }
      }
      if (!recovery && input.params.fingerprint) {
        request.prompt = input.prompt;
        request.images = [];
        request.videos = [];
        request.audios = [];
        delete request.firstFrame;
        delete request.lastFrame;
        for (const [index, reference] of input.inputs.entries()) {
          if (!reference.data || !/^(image|video|audio)\//.test(reference.mime)) throw new Error("镜头参考媒体不可读");
          const folder = `assets/productionRefs/${context.jobId}`;
          const resolved = await resolveWorkspacePath(directory, folder, true);
          await mkdir(resolved.path, { recursive: true });
          const name = `reference${index}${crypto.randomUUID()}`;
          await writeWorkspaceFile(join(resolved.path, name), reference.data, true);
          const file = { path: `${folder}/${name}`, mimeType: reference.mime };
          if (reference.mime.startsWith("video/")) request.videos.push(file);
          else if (reference.mime.startsWith("audio/")) request.audios.push(file);
          else if (input.kind === "video" && reference.role === "START_FRAME" && !Array.isArray(request.mode)) request.firstFrame = file;
          else if (reference.role === "END_FRAME") request.lastFrame = file;
          else request.images.push(file);
        }
      }
      const files = await generateMediaDirect(directory, input.kind as "image" | "video", {
        ...request,
        // 不支持种子的供应商保留原始请求，不能传入任务自动生成的内部种子。
        ...(input.negativePrompt ? { negativePrompt: input.negativePrompt } : {}),
        ...(providerId !== "tencentWand" && providerId !== "token01"
          && !(providerId === "atlasCloud" && modelId === "minimax/h3-developer/reference-to-video")
          && input.params.seed !== undefined ? { seed: Number(input.params.seed) } : {}),
      }, input.signal, async task => {
        // 先持久化回执与交付检查点；恢复只收取原结果，不创建子任务或重新生成。
        const previous = api.scoped(context.workspaceId).get("generation_jobs", context.jobId)?.parameters?.remoteTask;
        if (previous?.id && task.id && previous.id !== task.id) throw new Error("原供应商任务号不可替换，禁止重新提交");
        api.dbRun("UPDATE generation_jobs SET parameters=json_set(parameters,'$.remoteTask',json(?),'$.recoveryFailures',?) WHERE id=? AND workspace_id=?", JSON.stringify({ ...previous, ...task, id: task.id ?? previous?.id, providerId, modelId, mediaType: input.kind, mode: request.mode, updatedAt: new Date().toISOString() }), task.id && !["submitting", "unknown"].includes(task.status) ? 0 : Number(api.scoped(context.workspaceId).get("generation_jobs", context.jobId)?.parameters?.recoveryFailures ?? 0), context.jobId, context.workspaceId);
      }, { jobId: context.jobId, task: recovery });
      const outputs = [];
      for (const file of files) {
        const { path } = await resolveWorkspacePath(directory, file.path);
        outputs.push({
          data: await readFile(path),
          mime: file.mimeType,
          workspacePath: file.path,
          duration: input.kind === "video" ? request.duration : undefined,
        });
      }
      return { outputs, costUsd: null };
    },
  );
}

export async function prepareShot(directory: string, kind: "image" | "video", shotId: string, { blockingScope: ignoredScope, ...request }: MediaGenerationRequest, previewOnly = false) {
  if (request.referenceViews?.length) throw Object.assign(new Error("正式镜头的机位参考须先绑定到镜头制作规格，不能仅在生成请求中附加"), { status: 400 });
  if (request.images?.length || request.videos?.length || request.audios?.length || request.firstFrame || request.lastFrame) {
    throw Object.assign(new Error("正式镜头的参考素材须先绑定到镜头或资产，首帧须采用为主关键帧；不能在生成请求中直接传入参考文件，否则不会进入编译结果"), { status: 400 });
  }
  if (kind === "video") {
    const blocked = await coverageGate(directory);
    if (blocked) throw Object.assign(new Error(`对白覆盖未通过：${blocked}`), { status: 400, retryable: false });
  }
  assertModelSelection(kind === "image" && isSelectedModel("imageEdit", request.providerId, request.modelId) ? "imageEdit" : kind, request.providerId, request.modelId);
  const tenant = currentTenant();
  const api = cloud();
  if (!tenant || !api || tenant.role === "VIEWER") throw Object.assign(new Error("无权制作镜头"), { status: 403 });
  const scope = api.scoped(tenant.workspaceId, tenant.userId);
  const model = (await listMediaModels(true)).find(item => item.providerId === request.providerId && item.modelId === request.modelId && item.type === kind);
  if (!model) throw Object.assign(new Error("模型不存在"), { status: 400 });
  if (kind === "image") {
    const routed = routeImageEditModel(request, true);
    if (routed.providerId !== request.providerId || routed.modelId !== request.modelId) {
      const hasReferences = request.localRepair || api.prepareWorkspaceShot({ workspaceId: tenant.workspaceId, projectId: workspaceProject(directory)!, shotId, kind,
        providerId: request.providerId, modelId: request.modelId, mode: model.mode, inspectReferences: true }).compiled.inputs.some(input => !!input.mediaId);
      if (hasReferences) return prepareShot(directory, kind, shotId, routed, previewOnly);
    }
  }
  if (request.localRepair) {
    const frame = scope.get("keyframes", request.localRepair.keyframeId);
    const media = frame?.mediaId && scope.get("media", frame.mediaId);
    if (kind !== "image" || frame?.shotId !== shotId || !media?.width || !media?.height) throw new Error("精修需要当前镜头原图及实际宽高");
    const ratios = request.ratio ? [request.ratio] : model.imageRatios?.length ? model.imageRatios : [`${media.width}:${media.height}`];
    const ratio = ratios.find(value => {
      const [width, height] = value.split(":").map(Number);
      return width > 0 && height > 0 && Math.abs(media.width - media.height * width / height) <= 1;
    });
    if (!ratio) throw new Error("精修须保持原图画幅；当前画幅或模型不支持，不能通过裁剪、拉伸改变原构图");
    request = { ...request, ratio };
  }
  if (kind === "video" && !request.durationReason) {
    const shot = api.scoped(tenant.workspaceId).get("shots", shotId);
    if (shot && shot.projectId === workspaceProject(directory)) request = { ...request, durationReason: shot.durationReason };
  }
  request = await applyMediaQuality(directory, kind, request, model);
  validateCameraRequest(model, request, kind);
  if (kind === "video") {
    // 模式可能是字符串或一组参考上限；按完整候选比较，不能接受客户端自报能力。
    const shot = api.scoped(tenant.workspaceId).get("shots", shotId);
    if (!shot || shot.projectId !== workspaceProject(directory)) throw Object.assign(new Error("镜头不存在"), { status: 404 });
    assertMultiShotCapability(model, request.mode, shot.camera?.design?.timeline ?? shot.musicVideo?.timeline);
    const modes = Array.isArray(model.mode) ? model.mode : [model.mode];
    if (!modes.some(mode => JSON.stringify(mode) === JSON.stringify(request.mode))) throw Object.assign(new Error("所选模式不受模型支持"), { status: 400 });
    if (model.durationResolutionMap?.length && !model.durationResolutionMap.some(rule => rule.duration.includes(request.duration!) && rule.resolution.includes(request.resolution!))) throw Object.assign(new Error("时长与分辨率组合不受模型支持"), { status: 400 });
  }
  const result = api.prepareWorkspaceShot({ workspaceId: tenant.workspaceId, projectId: workspaceProject(directory)!, shotId, kind,
    providerId: request.providerId, modelId: request.modelId, mode: kind === "image" ? model.mode : request.mode, cameraTrajectory: model.cameraTrajectory === true, nativeDialogue: model.nativeDialogue === true, audio: model.audio, localRepair: request.localRepair, ...(previewOnly ? { previewOnly: true } : {}) });
  if (request.candidateDirection) {
    if (request.localRepair || kind !== "image") throw Object.assign(new Error("系列变体仅支持普通关键帧"), { status: 400 });
    const direction = request.candidateDirection;
    if (result.compiled.inputs.some(ref => ref.lockLevel === "LOCK" && ((direction.composition && ref.role === "COMPOSITION") || (direction.pose && ref.role === "PERFORMANCE")))) throw Object.assign(new Error("变体要求与已锁定的构图或表演参考冲突，请先调整参考约束"), { status: 400 });
    const note = ["候选变化仅在当前镜头规格和参考锁定允许范围内执行；保持身份、服装、商品、场景、光照及镜头动作起态。", direction.pose && `姿势：${direction.pose}`, direction.composition && `构图：${direction.composition}`].filter(Boolean).join("\n");
    result.compiled.sections.candidateDirection = note;
    result.compiled.prompt += `\n\nCANDIDATE DIRECTION:\n${note}`;
  }
  if (kind === "image" && request.providerId === "token01" && (result.compiled.negativePrompt || request.negativePrompt)) {
    result.compiled.warnings.push("Token01 图片接口没有独立负向提示词字段；排除项会作为自然语言附加到提示词，效果须在实际结果中核验。");
  }
  if (kind === "video" && request.providerId === "atlasCloud" && request.modelId === "minimax/h3-developer/reference-to-video" && (result.compiled.negativePrompt || request.negativePrompt)) {
    result.compiled.warnings.push("Atlas H3 图片参考模式会把排除项作为自然语言附加在镜头提示末尾。");
  }
  if (kind === "video" && !request.ratio && result.keyframeId) {
    const frame = scope.get("keyframes", result.keyframeId);
    const media = frame && scope.get("media", frame.mediaId);
    if (!frame || !media?.width || !media.height) throw new Error("主帧实际宽高尚未核验，不能猜测视频画幅");
    const ratio = frame.meta?.parameters?.request?.ratio || mediaRatios.find(ratio => matchesAspect(media.width, media.height, ratio)) || `${media.width}:${media.height}`;
    request = { ...request, ratio };
  }
  if (kind === "video") {
    try { await assertCurrentSpeechAudio(directory, api.scoped(tenant.workspaceId).get("shots", shotId)!); }
    catch (cause) {
      if (!previewOnly) throw cause;
      result.compiled.warnings.push(`配音规划未完成：${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  if (kind === "video" && result.audioMode === "generated") {
    if (!model.audio || request.generateAudio === false) throw Object.assign(new Error("本镜对白或声音方案需要生成声音，不能关闭音轨、删除台词或改成成片叠对白；此次未提交生成"), { status: 400 });
    request = { ...request, generateAudio: true };
  }
  if (kind === "video" && result.audioMode === "silent" && (model.audio === true || request.generateAudio === true || (model.audio === "optional" && request.generateAudio !== false))) {
    throw Object.assign(new Error("MV 方案要求无声素材，请关闭 generateAudio 或更换支持无声输出的模型"), { status: 400 });
  }
  if (model.promptControl === "imageAndCameraOnly") result.compiled.warnings.push("此模型仅执行首帧与数值相机轨迹：编译文本用于审阅与记录，不会送入逐请求文本控制。表演、声音与文字约束须通过生成后的实际观看验收。");
  if (kind === "video" && request.duration !== result.duration) throw Object.assign(new Error("生成时长须与镜头的生成时长规格一致，请先保存"), { status: 400 });
  const sections = result.compiled.sections;
  const shot = scope.get("shots", shotId)!;
  const hiddenIds: string[] = kind === "image" ? shot.initiallyHiddenAssetIds ?? [] : [];
  const hiddenNames = hiddenIds.map(id => scope.get("assets", id)?.name).filter(Boolean);
  const lookup = shotBlockingLookup(shot, () => scope.list("shots", { projectId: shot.projectId }));
  const axisError = await blockingAxisIssue(directory, [shotId, request.outputName ?? ""], {
    ...lookup, axisCrossing: shot.camera?.axisCrossing,
  });
  if (axisError) {
    if (!previewOnly) throw Object.assign(new Error(axisError), { status: 400, retryable: false });
    result.compiled.warnings.push(`创作准备未完成：${axisError}`);
  }
  if (shot.source?.revisionId && !shot.camera?.axisCrossing?.trim()) {
    const crossingWarning = result.compiled.warnings.find(warning => warning.startsWith("生成前连续性提醒（high）：Camera crosses the 180° axis"));
    if (crossingWarning) {
      if (!previewOnly) throw Object.assign(new Error(`生成前已拦截 180° 越轴：${crossingWarning}。请先将 camera.side 调回同侧或填写 camera.axisCrossing 换轴动机`), { status: 400, retryable: false });
      result.compiled.warnings.push("创作准备未完成：镜头跨越 180° 轴线且未声明 camera.axisCrossing 换轴动机，请在生成前修正");
    }
  }
  const hasStaging = !!(sections.blocking || sections.staging || kind === "image" && sections.shotDesign);
  const promptProfile = resolvePromptProfile(kind, request.modelId);
  const projectShots = scope.list("shots", { projectId: shot.projectId });
  const visibleIds: string[] = shot.visibleAssetIds ?? shot.assetIds ?? [];
  const visibleCharacters = visibleIds
    .map(id => scope.get("assets", id))
    .filter((asset): asset is NonNullable<typeof asset> => !!asset && ["Character", "Creature"].includes(asset.type));
  const fullBodyCue = [shot.action, shot.camera?.shotSize, shot.camera?.design?.subjectPath, shot.camera?.design?.start, shot.camera?.design?.end].filter(Boolean).join(" ");
  if (/蹲下|起身|站起|坐下|走远|走向|行走|奔跑|跳跃|转身|背身|全景|远景|全身|\b(?:ws|ews|mws|full[- ]?body|walk(?:ing)?|turn(?:ing)? around|back view)\b/i.test(fullBodyCue)) {
    const contracts = await readCharacterContracts(directory).catch(() => []);
    const missingFourView = visibleCharacters
      .filter(asset => asset.type === "Character" && asset.attributes?.fourView !== true)
      .filter(asset => !contracts.some(contract => contract.hasFourView && (contract.assetId === asset.id || sameSubject(contract.name, asset.name))))
      .map(asset => asset.name);
    if (missingFourView.length) {
      result.compiled.warnings.push(`四视图穿帮提醒：本镜含全身/下半身或转身动作，但角色「${missingFourView.join("、")}」尚无四视图参考，下装、鞋履或背面造型易漂移；建议补四视图或在首帧明确完整服饰`);
    }
  }
  // ACT: 即使已有文字调度也保留走位板的左右站位、朝向视线与过肩关系；起幅未出场人物由 excludedNames 过滤，避免剧透。
  const layout = (await blockingLine(directory, [shotId, request.outputName ?? ""], {
    ...lookup, excludedNames: hiddenNames,
  })).replace(/^BLOCKING:\s*/, "");
  if (layout && !result.compiled.prompt.includes(layout)) {
    if (promptProfile === "timelineAV") {
      sections["空间走位"] = layout;
      result.compiled.prompt += `\n空间走位：${layout}`;
    } else {
      const key = hasStaging ? "spatialLandmarks" : "blocking";
      sections[key] = layout;
      result.compiled.prompt += `\n${key.toUpperCase()}: ${layout}`;
    }
  } else if (!layout && visibleCharacters.length >= 2) {
    const sameSceneShots = projectShots.filter(item =>
      (shot.sceneId && item.sceneId === shot.sceneId)
      || (shot.source?.sceneId && item.source?.sceneId === shot.source.sceneId && item.sequenceId === shot.sequenceId));
    if (sameSceneShots.length >= 2) {
      result.compiled.warnings.push(`走位提醒：本场有 ${visibleCharacters.length} 位出镜角色且含 ${sameSceneShots.length} 个镜头，尚未建立本场走位板（productionSpec blocking）；多人正反打或交锋易左右站反或跳轴，建议先建走位板`);
    }
  }
  if (kind === "video" && promptProfile === "structuredDirector" && !shot.assetIds?.length && shot.visibleAssetIds == null) {
    // 没有出镜清单的旧镜头只按原始动作识别人物，避免编译模板把产品空镜误判为人物。
    result.compiled.prompt = withHumanPerformance(result.compiled.prompt, shot.action ?? "");
    const direction = /^HUMANPERFORMANCE: (.+)$/m.exec(result.compiled.prompt)?.[1];
    if (direction) result.compiled.sections.humanPerformance = direction;
  }
  if (request.visualModifiers) {
    const timeline = kind === "video" ? shot.camera?.design?.timeline ?? shot.musicVideo?.timeline ?? [] : [];
    prepareVisualModifiers({ ...request, prompt: result.compiled.prompt, storyboard: undefined }, model);
    // 正式请求保留结构化修饰供指纹重算；后台发送的是编译后的正文。
    result.compiled.prompt = compileVisualModifiers(result.compiled.prompt, request.visualModifiers, timeline);
    result.compiled.sections.visualModifiers = compileVisualModifiers("", request.visualModifiers, timeline);
  }
  if (promptProfile === "conciseVisual") {
    const world = scope.list("worlds", { projectId: shot.projectId })[0];
    const distilled = await distillConcisePrompt(directory, kind, result.compiled.prompt, {
      hasReference: result.compiled.inputs.some(ref => ref.sent),
      stylized: isStylizedPrompt(result.compiled.prompt, world?.realism ?? ""),
    });
    result.compiled.prompt = distilled.prompt;
    if (distilled.distilled) result.compiled.warnings.push("已按 Midjourney 精炼视觉画像蒸馏为短英文提示词（主体前置、去工程标签与否定词）；请核对预览结果。");
  }
  const limit = promptLimit(kind, request.providerId, request.modelId, request.mode, request.generateAudio);
  if (limit) {
    const original = result.compiled.prompt;
    result.compiled.prompt = await optimizeCompiledPrompt(directory, result.compiled.sections, original, result.compiled.negativePrompt || request.negativePrompt, limit);
    if (result.compiled.prompt !== original) result.compiled.warnings.push(`已根据模型 ${limit} 字符上限自动精简视觉背景；动作、对白、时间线与关键约束保留原文。请核对预览和生成结果。`);
  }
  assertPromptPolicy({ ...request, prompt: result.compiled.prompt, negativePrompt: result.compiled.negativePrompt || request.negativePrompt }, kind, result.compiled.inputs);
  result.fingerprint = createHash("sha256").update(JSON.stringify([result.fingerprint, result.compiled.prompt, request.ratio, request.size, request.resolution, request.duration, request.generateAudio, request.cameraTrajectory, request.imageAndCameraOnly])).digest("hex");
  return { ...result, request: { ...request, shotId, productionFingerprint: result.fingerprint, prompt: result.compiled.prompt, negativePrompt: result.compiled.negativePrompt || request.negativePrompt, seed: request.seed ?? result.compiled.seed } };
}
