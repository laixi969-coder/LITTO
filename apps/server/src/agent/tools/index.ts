import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { storyImpact } from "@toonflow/tool-scene-list/storyProject";
import { t } from "@/lib/i18n";
import { listMediaModels, generateMedia, readReference } from "@/utils/media/generation";
import { composeFilm } from "@/utils/media/compose";
import { z } from "zod";
import { createClientFfmpeg } from "@/utils/ffmpeg";
import { basename, dirname, join, relative, resolve } from "node:path";
import { access, constants, copyFile, lstat, mkdir, readFile, readdir, rm, rmdir, stat, withFileAccess } from "@toonflow/file";
import {
  defineTool, createReadToolDefinition, createWriteToolDefinition, createEditToolDefinition, createLsToolDefinition,
  detectSupportedImageMimeTypeFromFile, type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { CanvasContext, QuestionContext, ToolContext, ToolFiles } from "@toonflow/tools-scaffold/runtime";
import conf from "@/utils/conf";
import { isWithin, resolveWorkspacePath, writeWorkspaceFile, renameWorkspaceFile, lockWorkspaceFiles, protectWorkspaceRoot } from "@/utils/workspace/files";
import { listTools, loadTool, validateToolConfig } from "@/utils/plugins/tools";
import { createSkillContext } from "@/agent/skills";
import { cloud } from "@/lib/cloud";
import { currentTenant } from "@/utils/tenant";
import { workspaceProject, prepareShot } from "@/utils/media/jobs";
import { blockingRequestSchema, buildBlocking, readBlocking, shotBlockingLookup } from "@/utils/media/blocking";
import { readProjectAsset } from "@/utils/media/projectCast";
import { imageGenerationSchema, videoGenerationSchema } from "@toonflow/tool-media-generation/runtime";
import { readStoryContext, readStoryProject, applyStoryAction, checkSources, requestStoryApproval, requestStoryDecision } from "@/utils/story";
import { requestKeyframeApproval } from "@/utils/media/keyframeApproval";
import { requestProductionDecision } from "@/utils/media/productionDecision";
import { readVoiceProject, planWorkspaceSpeech } from "@/utils/media/voiceDecision";
import { prepareSpeechAudio, inspectSpeechSync, importSpeechTake } from "@/utils/media/lipSync";
import { syncShotSpeech } from "@/utils/media/speechAssembly";
import { speechSegmentSchema, speechSyncPathsSchema, speechTakeInputSchema } from "@toonflow/tool-media-generation/voiceProject";
import { planMediaGeneration, readMediaQuality, saveMediaQuality } from "@/utils/media/quality";
import { listAiModels } from "@/utils/ai";
import { narrativePlan, narrativeFailures, reviewNarrative } from "@/utils/autoFilm/narrative";
import { cameraObservationPlan, observeVideo, videoObservationModel } from "@/utils/autoFilm/observe";

export function createAgentToolContext(cwd: string, config: Record<string, unknown> = {}, canvas?: CanvasContext, question?: QuestionContext, parentSignal?: AbortSignal): ToolContext {
  const skillsDirectory = join(dirname(conf.path), "skills");
  const resolvePath = async (path: string, readOnly = false) => {
    const absolute = resolve(cwd, path);
    const root = readOnly && isWithin(skillsDirectory, absolute) ? skillsDirectory : cwd;
    return (await resolveWorkspacePath(root, relative(root, absolute), true)).path;
  };
  const withWritePaths = async (paths: string[], operation: (targets: string[]) => Promise<void>) => {
    const targets = await Promise.all(paths.map(path => resolvePath(path)));
    const release = lockWorkspaceFiles(targets);
    try { await operation(targets); }
    finally { release(); }
  };
  const mediaSignal = (signal?: AbortSignal) => parentSignal && signal ? AbortSignal.any([parentSignal, signal]) : parentSignal ?? signal;
  async function publishFile(path: string, signal?: AbortSignal, label?: string) {
    if (!canvas) return;
    try { await canvas.call({ name: "publishFile", args: { path, ...(label ? { label } : {}) } }, mediaSignal(signal)); }
    catch (error) { throw new Error(`文件已保存：${path}，但画布展示失败：${error instanceof Error ? error.message : error}。仅重试 publishFile，禁止重新生成或覆盖文件。`); }
  }
  async function generateAndPublish(kind: "image" | "video" | "audio", request: Parameters<typeof generateMedia>[2], signal?: AbortSignal, onProgress?: (message: string) => void) {
    if (kind !== "audio" && !request.shotId && !request.purpose) {
      const api = cloud(), tenant = currentTenant();
      const projectId = api && tenant ? workspaceProject(cwd) : undefined;
      if (projectId && api!.scoped(tenant!.workspaceId).list("shots", { projectId }).length) {
        throw new Error("当前项目已有正式镜头，生成分镜须传 shotId 并先 compile 取得 productionFingerprint，以继承共同质感与参考。仅基础资产可标 purpose=asset；用户明确要求的独立画面可标 purpose=standalone。此次未提交生成、未消耗算力。");
      }
    }
    const result = await generateMedia(cwd, kind, request, mediaSignal(signal), onProgress);
    onProgress?.("结果已保存，正在补充画布节点与连线");
    const failures: string[] = [];
    for (const asset of result) {
      try { await publishFile(asset.path, signal, request.outputName); }
      catch (error) {
        mediaSignal(signal)?.throwIfAborted();
        failures.push(error instanceof Error ? error.message : String(error));
      }
    }
    if (failures.length) throw new Error(`生成结果均已保存：${result.map(asset => asset.path).join("、")}。${failures.join("；")}`);
    return result;
  }
  const files: ToolFiles = {
    readFile: async (path, readOnly = false) => readFile(await resolvePath(path, readOnly)),
    access: async (path, readOnly = false) => access(await resolvePath(path, readOnly)),
    stat: async (path, readOnly = false) => stat(await resolvePath(path, readOnly)),
    readdir: async (path, readOnly = false) => readdir(await resolvePath(path, readOnly)),
    detectImageMimeType: async (path, readOnly = false) => {
      const target = await resolvePath(path, readOnly);
      return withFileAccess([target], "read", () => detectSupportedImageMimeTypeFromFile(target));
    },
    async writeFile(path, content, exclusive = false) {
      await withWritePaths([path], async ([target]) => { await writeWorkspaceFile(target, content, exclusive); });
      if (/\.(md|markdown|txt)$/i.test(path)) await publishFile(relative(cwd, await resolvePath(path)).split("\\").join("/"));
    },
    async mkdir(path, recursive = false) {
      const target = await resolvePath(path);
      const info = recursive ? await lstat(target).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; return null; }) : null;
      // SDK 写文件前会确保父目录存在；已有目录无需加锁，否则会撞上目录内正在运行的对话锁。
      if (info?.isDirectory()) return;
      await withWritePaths([path], async ([target]) => { await mkdir(target, { recursive }); });
    },
    rename: (path, target) => withWritePaths([path, target], async ([source, destination]) => {
      protectWorkspaceRoot(cwd, source);
      protectWorkspaceRoot(cwd, destination);
      await renameWorkspaceFile(source, resolve(dirname(destination), basename(resolve(cwd, target))));
    }),
    remove: (path, recursive = false) => withWritePaths([path], async ([target]) => {
      protectWorkspaceRoot(cwd, target);
      if ((await lstat(target)).isDirectory() && !recursive) await rmdir(target);
      else await rm(target, { recursive });
    }),
    copyFile: (path, target, exclusive = false) => withWritePaths([path, target], async ([source, destination]) => {
      protectWorkspaceRoot(cwd, destination);
      await copyFile(source, destination, exclusive ? constants.COPYFILE_EXCL : 0);
    }),
  };
  return {
    story: {
      read: () => readStoryContext(cwd),
      validateSources: async () => checkSources(cwd, (await readStoryProject(cwd)).sources),
      apply: (version, action) => applyStoryAction(cwd, version, action),
      requestApproval: question ? (toolCallId, revisionId, signal) => requestStoryApproval(cwd, toolCallId, revisionId, question, mediaSignal(signal)) : undefined,
      requestDecision: question ? (toolCallId, decision, signal) => requestStoryDecision(cwd, toolCallId, decision, question, mediaSignal(signal)) : undefined,
    },
    cwd, config, files, resolvePath, writeFile: files.writeFile, canvas, question, skills: createSkillContext(cwd),
    ffmpeg: signal => createClientFfmpeg(cwd, signal),
    media: {
      requestProductionDecision: question ? (toolCallId, input, signal) => requestProductionDecision(cwd, toolCallId, input, question, mediaSignal(signal)) : undefined,
      requestKeyframeApproval: question ? (toolCallId, keyframeIds, signal) => requestKeyframeApproval(cwd, toolCallId, keyframeIds, question, mediaSignal(signal)) : undefined,
      async production(operation, data, signal) {
        signal?.throwIfAborted();
        if (operation === "readVoice") return (await readVoiceProject(cwd)).project;
        if (operation === "syncSpeech") return syncShotSpeech(cwd, data, mediaSignal(signal));
        if (operation === "planSpeech") return planWorkspaceSpeech(cwd, data, mediaSignal(signal));
        if (operation === "prepareSpeech") return prepareSpeechAudio(cwd, z.strictObject({ audio: speechSegmentSchema }).parse(data).audio, mediaSignal(signal));
        if (operation === "inspectSpeech") {
          const input = speechSyncPathsSchema.parse(data);
          return inspectSpeechSync(cwd, input.audioPath, input.videoPath, mediaSignal(signal), input.sourceVideoPath);
        }
        if (operation === "importSpeech") return importSpeechTake(cwd, speechTakeInputSchema.parse(data));
        if (operation === "planGeneration") return planMediaGeneration(cwd, data);
        if (operation === "readQuality") return (await readMediaQuality(cwd)).preferences;
        if (operation === "setQuality") return saveMediaQuality(cwd, data, undefined, signal);
        const api = cloud(), tenant = currentTenant();
        if (!api || !tenant || tenant.role === "VIEWER") throw new Error("制片工具需要已登录且有编辑权限的工作区");
        const scope = api.scoped(tenant.workspaceId, tenant.userId), projectId = workspaceProject(cwd)!;
        if (operation === "blocking") {
          const { shotId, scene, save } = blockingRequestSchema.pick({ scene: true, save: true }).partial().extend({ shotId: z.string().min(1).max(128) }).strict().parse(data);
          const shot = scope.get("shots", shotId);
          if (!shot || shot.projectId !== projectId) throw new Error("走位镜头不属于当前项目");
          const lookup = shotBlockingLookup(shot, () => scope.list("shots", { projectId }));
          if (!scene) return readBlocking(cwd, lookup, [shotId]);
          if (!lookup.scope) throw new Error("请先为镜头指定剧本来源场次或制作场次，再保存分场走位");
          return buildBlocking(cwd, { scene, blockingScope: lookup.scope, save });
        }
        const publishRender = async (renderId: string) => {
          const render = scope.get("renders", renderId);
          if (!render || render.projectId !== projectId || render.status !== "SUCCEEDED" || !render.mediaId) throw new Error("当前项目中没有可用的渲染成片");
          if (render.manifest?.quality?.coverage === "fileIntegrity") throw new Error("成片文件完整性检查未通过，请恢复原文件并重新检测");
          const media = api.finalRenderMedia(scope, render);
          if (!media || media.mime !== "video/mp4") throw new Error("成片媒体与当前项目的导出记录不符");
          const path = `render${render.id}.mp4`;
          const target = await resolveWorkspacePath(cwd, path, true);
          const bytes = await api.storage.get(media.storageKey);
          mediaSignal(signal)?.throwIfAborted();
          if (!bytes.length || createHash("sha256").update(bytes).digest("hex") !== media.hash) throw new Error("成片媒体校验失败");
          const release = lockWorkspaceFiles([target.path]);
          try {
            await writeWorkspaceFile(target.path, bytes, true).catch(async (error: NodeJS.ErrnoException) => {
              if (error.code !== "EEXIST") throw error;
              if (createHash("sha256").update(await readFile(target.path)).digest("hex") !== media.hash) throw new Error(`同名文件内容不同：${path}，请先处理冲突`);
            });
          } finally { release(); }
          if (!canvas) return { path, published: false, message: "成片已保存到工作区，请打开画布后重试展示" };
          try {
            const node = await canvas.call({ name: "publishVideo", args: { path, label: `${render.manifest?.options?.draft ? "粗剪预览" : "成片"} · ${scope.get("sequences", render.sequenceId)?.name ?? "影片"}` } }, mediaSignal(signal));
            return { path, published: true, node };
          } catch (error) {
            return { path, published: false, message: `成片已保存，但画布展示失败：${error instanceof Error ? error.message : error}。请重试 publishRender，无需重新渲染。` };
          }
        };
        if (operation === "publishRender") {
          const { renderId } = z.strictObject({ renderId: z.string().min(1) }).parse(data);
          return publishRender(renderId);
        }
        if (operation === "readAsset") return readProjectAsset(cwd, data, mediaSignal(signal));
        if (operation === "readVisionModels") return { models: listAiModels(), note: "已选语言模型；图片输入能力以实际供应商响应为准，检查失败不视为通过" };
        if (operation === "analyzeReference" || operation === "inspectAdPilot" || operation === "inspectAdFilm") {
          const models = listAiModels();
          if (!data.model && models.length > 1) throw new Error("当前有多个已选语言模型，请先 readVisionModels 并传 model 指定用于视觉检查的模型");
          const model = data.model ?? (models.length === 1 ? { providerId: models[0]!.providerId, modelId: models[0]!.modelId } : undefined);
          return api.inspectAd(scope, projectId, operation, { ...data, model }, tenant.userId, mediaSignal(signal));
        }
        if (operation === "sequence" && data.storyRevisionId === undefined) {
          const story = await readStoryProject(cwd);
          if (story.approvedId) data = { ...data, storyRevisionId: story.approvedId };
        }
        if (operation === "shot" || operation === "updateShot" && data.source !== undefined) {
          const story = await readStoryProject(cwd);
          const revision = story.revisions.find(item => item.id === story.approvedId);
          if (revision && data.source === undefined) throw new Error("当前项目已有采用剧本，新建分镜须提供 source:{sceneId}；先读取对应场次完整行动与反应，不能只凭镜头标题重写剧情");
          if (data.source !== undefined) {
            const source = z.strictObject({ sceneId: z.string().regex(/^s\d{2,3}$/) }).parse(data.source);
            const scene = revision?.scenes.find(item => item.sceneId === source.sceneId);
            if (!revision || !scene) throw new Error("来源场次必须属于当前已采用的剧本");
            data = { ...data, source: { sceneId: scene.sceneId, revisionId: revision.id, episodeNumber: scene.episodeNumber, sceneText: scene.text, speech: scene.speech, knowledge: scene.knowledge } };
          }
        }
        if (operation === "reviewNarrative" || operation === "observeNarrative") {
          const parsed = z.strictObject({ sequenceIds: z.array(z.string().min(1)).min(1).max(100), mediaId: z.string().min(1).optional() }).parse(data);
          const { sequenceIds } = parsed;
          if (operation === "observeNarrative" && !parsed.mediaId) throw new Error("观察实际视频须提供 mediaId");
          const sequences = sequenceIds.map(id => scope.get("sequences", id));
          if (sequences.some(sequence => !sequence || sequence.projectId !== projectId)) throw new Error("只能审查当前项目的序列");
          const story = await readStoryProject(cwd);
          const input = { directory: cwd, projectId, sequenceIds, storyRevisionId: story.approvedId ?? undefined,
            script: sequences.map(sequence => sequence!.script ?? "").join("\n") };
          const snapshot = await narrativePlan(input);
          // 无采用稿也能按当前镜头规格看听实片，逐场核对原稿仍由 reviewNarrative 检查。
          const review = snapshot.plan.revision || operation === "reviewNarrative"
            ? await reviewNarrative(snapshot, mediaSignal(signal) ?? new AbortController().signal) : undefined;
          if ((await narrativePlan(input)).key !== snapshot.key) throw new Error("审查期间剧本、分镜或剪辑已变化，请重新核对");
          const issues = [...snapshot.issues, ...(review ? narrativeFailures(review) : [])];
          if (operation === "observeNarrative") {
            const mediaId = parsed.mediaId!;
            const plan = await cameraObservationPlan(cwd, projectId, mediaId, sequenceIds);
            const observerKey = videoObservationModel().key;
            const events = review?.scenes.flatMap(scene => (scene.events ?? []).map(event => ({ ...event, sceneId: scene.sceneId }))) ?? [];
            const observation = await observeVideo(cwd, projectId, projectId, mediaId, JSON.stringify(snapshot.plan), mediaSignal(signal) ?? new AbortController().signal, plan, events, sequenceIds);
            if ((await narrativePlan(input)).key !== snapshot.key || videoObservationModel().key !== observerKey) throw new Error("观察期间剧本、分镜或审片模型已变化，请重新观察");
            return { issues, observation, storyKey: snapshot.key, observerKey };
          }
          return { ready: !issues.length, issues, warnings: snapshot.warnings, review };
        }
        if (operation === "readStoryImpact") {
          const story = await readStoryProject(cwd);
          const revision = story.revisions.find(item => item.id === story.approvedId);
          const shots = scope.list("shots", { projectId });
          const voice = (await readVoiceProject(cwd)).project;
          const impacts = new Map(story.revisions.map(previous => [previous.id, revision ? storyImpact(previous, revision) : null]));
          return { revisionId: revision?.id, shots: shots.map(shot => {
            const scene = revision?.scenes.find(item => item.sceneId === shot.source?.sceneId);
            const sequence = scope.get("sequences", shot.sequenceId);
            const linked = Boolean(shot.source?.sceneId);
            const impact = impacts.get(shot.source?.revisionId);
            const dependent = Boolean(impact?.dependent.includes(shot.source?.sceneId));
            const stale = linked ? !scene || scene.text !== shot.source.sceneText || scene.speech !== shot.source.speech || scene.knowledge !== shot.source.knowledge || Boolean(impact?.changed.includes(shot.source.sceneId)) || dependent
              : shot.source?.scriptHash ? createHash("sha256").update(sequence?.script ?? "").digest("hex") !== shot.source.scriptHash : null;
            const edit = api.getEdit(scope, shot.sequenceId, false);
            return { shotId: shot.id, source: shot.source, stale, dependent,
              voiceLineIds: voice.lines.filter(line => line.shotId === shot.id || linked && line.storySource?.sceneId === shot.source.sceneId).map(line => line.id),
              takeIds: scope.list("takes", { shotId: shot.id }).map(take => take.id),
              clips: edit.clips.filter(clip => clip.shotId === shot.id || clip.refId?.startsWith(`${shot.id}:`) || clip.linkedClipId && edit.clips.some(parent => parent.id === clip.linkedClipId && parent.shotId === shot.id)).map(clip => ({ id: clip.id, start: clip.start, end: clip.start + clip.duration })),
            };
          }) };
        }
        if (operation === "sequence") {
          const story = await readStoryProject(cwd);
          const revision = story.revisions.find(item => item.id === story.approvedId);
          return api.workspaceProduction(scope, projectId, operation, { ...data, kind: data.kind ?? revision?.brief.kind ?? story.brief.kind, storyRevisionId: revision?.id }, tenant.userId);
        }
        if (operation === "importKeyframe") {
          const input = z.strictObject({ shotId: z.string().min(1), path: z.string().min(1).max(2048) }).parse(data);
          if (scope.get("shots", input.shotId)?.projectId !== projectId) throw new Error("镜头不属于当前项目");
          const image = await readReference(cwd, { path: input.path, mimeType: "image/png" }, "image", signal);
          signal?.throwIfAborted();
          return api.importWorkspaceKeyframe(scope, projectId, input.shotId, Buffer.from(image.data, "base64"), input.path);
        }
        if (operation === "continuationFrame") {
          const { image, ...result } = await api.extractContinuationFrame(scope, projectId, data);
          signal?.throwIfAborted();
          const folder = "assets/continuation";
          const output = await resolveWorkspacePath(cwd, folder, true);
          await mkdir(output.path, { recursive: true });
          const path = `${folder}/${result.keyframe.id}.png`;
          const target = await resolveWorkspacePath(cwd, path, true);
          await writeWorkspaceFile(target.path, image);
          return { ...result, path, note: "这是前镜真实视频帧，可读图检查或作为新机位编辑参考；它不是动态镜头，也未自动采用。前镜改变后此候选失效。" };
        }
        if (operation === "importImage") {
          const input = z.strictObject({ path: z.string().min(1).max(2048) }).parse(data);
          const image = await readReference(cwd, { path: input.path, mimeType: "image/png" }, "image", signal);
          signal?.throwIfAborted();
          return api.importWorkspaceImage(scope, projectId, Buffer.from(image.data, "base64"));
        }
        if (operation === "importAudio") {
          const input = z.strictObject({ path: z.string().min(1).max(2048), kind: z.enum(["speech", "narration", "music", "sfx"]).default("speech") }).parse(data);
          const audio = await readReference(cwd, { path: input.path, mimeType: "audio/wav" }, "audio", signal);
          signal?.throwIfAborted();
          const savedNarration = input.kind === "narration" && (await readVoiceProject(cwd)).project.lines.some(line => line.kind === "narration" && (line.sourceAudio?.path === input.path || line.takes.some(take => take.audio.path === input.path)));
          return api.importWorkspaceAudio(scope, projectId, Buffer.from(audio.data, "base64"), input.kind, basename(input.path), savedNarration);
        }
        if (operation === "inspectFinal") {
          if (typeof data.renderId !== "string" || scope.get("renders", data.renderId)?.projectId !== projectId) throw new Error("成片不属于当前项目");
          return api.inspectFinalQuality(scope, data.renderId);
        }
        if (operation === "inspectQuality") {
          const { targets } = z.object({ targets: z.array(z.object({ type: z.enum(["keyframe", "take"]), id: z.string().min(1) })).min(1).max(100) }).parse(data);
          const results = await Promise.allSettled(targets.map(async target => api.inspectProductionQuality(scope, projectId, target.type, target.id)));
          return { results: results.map((result, index) => result.status === "fulfilled" ? { ...targets[index], ...result.value } : { ...targets[index], error: String(result.reason) }), quality: api.productionQualityView(scope, projectId) };
        }
        if (operation === "suggestCuts" || operation === "previewCut" || operation === "soundBridge") {
          const { sequenceId } = z.object({ sequenceId: z.string().min(1) }).parse(data);
          if (scope.get("sequences", sequenceId)?.projectId !== projectId) throw new Error("序列不属于当前项目");
          if (operation === "soundBridge") return api.soundBridge(scope, sequenceId, api.soundBridgeSchema.parse(data), mediaSignal(signal));
          const input = api.cutPairSchema.parse(data);
          const result = await api[operation](scope, sequenceId, input.leftId, input.rightId, input.expectedVersion);
          mediaSignal(signal)?.throwIfAborted();
          return result;
        }
        if (operation === "readEdit" || operation === "render") {
          if (typeof data.sequenceId !== "string" || scope.get("sequences", data.sequenceId)?.projectId !== projectId) throw new Error("序列不属于当前项目");
          if (operation === "readEdit") return api.editView(scope, api.getEdit(scope, data.sequenceId, true));
          const options = api.renderOptionsSchema.parse(data.options ?? {});
          const render = await api.startRender(tenant.workspaceId, projectId, data.sequenceId, tenant.userId, options);
          const completed = await api.waitNleRender(scope, render.id, mediaSignal(signal));
          const media = api.mediaView(api.finalRenderMedia(scope, completed));
          const delivery = completed.status === "SUCCEEDED" && completed.mediaId
            ? await publishRender(completed.id).catch(error => ({ published: false, message: `成片已渲染，但保存或展示失败：${error instanceof Error ? error.message : error}。请使用 publishRender 重试，无需重新渲染。` })) : null;
          return { ...completed, media: media ? { ...media, url: media.url.startsWith("/") ? `/cloud${media.url}` : media.url } : null, delivery };
        }
        if (operation === "compile") {
          if (data.kind !== "image" && data.kind !== "video" || typeof data.shotId !== "string") throw new Error("须提供 kind 和 shotId");
          const schema = data.kind === "image" ? imageGenerationSchema : videoGenerationSchema;
          const request = schema.parse(data.request);
          return prepareShot(cwd, data.kind, data.shotId, request, true);
        }
        return api.workspaceProduction(api.scoped(tenant.workspaceId, tenant.userId), workspaceProject(cwd)!, operation, data, tenant.userId);
      },
      listModels: listMediaModels,
      compose: (request, signal) => composeFilm(cwd, request, signal),
      generateImage: (request, signal, onProgress) => generateAndPublish("image", request, signal, onProgress),
      generateVideo: (request, signal, onProgress) => generateAndPublish("video", request, signal, onProgress),
      generateAudio: (request, signal, onProgress) => generateAndPublish("audio", request, signal, onProgress),
      async generateShots(kind, requests, signal, onProgress) {
        let completed = 0;
        const failures: string[] = [];
        const report = (progress: string) => onProgress?.(`已返回 ${completed}/${requests.length} 镜，失败或受阻 ${failures.length} 镜。${progress}${failures.length ? `\n${failures.join("\n")}` : ""}`);
        return Promise.all(requests.map(async request => {
          try {
            mediaSignal(signal)?.throwIfAborted();
            const parsed = (kind === "image" ? imageGenerationSchema : videoGenerationSchema).parse(request);
            if (kind === "image") {
              const api = cloud(), tenant = currentTenant();
              if (api && tenant) {
                const scope = api.scoped(tenant.workspaceId, tenant.userId);
                if (scope.get("shots", parsed.shotId!)?.projectId !== workspaceProject(cwd)) throw new Error("镜头不属于当前项目");
                const frames = scope.list("keyframes", { shotId: parsed.shotId });
                const jobs = scope.list("generation_jobs", { targetType: "shot", targetId: parsed.shotId, kind: "image" });
                if (frames.length || jobs.length) throw new Error(`此镜已有关键帧或生成请求，批量补图不会重复生成。请复用已有结果或查看原任务：${jobs.map(job => `${job.id} ${job.status}`).join("、")}`);
              }
            }
            const production = await prepareShot(cwd, kind, parsed.shotId!, parsed);
            const files = await generateAndPublish(kind, { ...production.request, productionFingerprint: production.fingerprint }, signal, progress => report(`镜头 ${parsed.shotId} · ${progress}`));
            return { shotId: parsed.shotId!, status: "success" as const, files };
          } catch (error) {
            failures.push(`镜头 ${request.shotId}：${error instanceof Error ? error.message : String(error)}`);
            return { shotId: request.shotId!, status: "blocked" as const, error: error instanceof Error ? error.message : String(error) };
          } finally { completed++; report("已有任务复用，失败不自动重发"); }
        }));
      },
    },
    sdk: {
      defineTool, createReadToolDefinition, createWriteToolDefinition, createEditToolDefinition, createLsToolDefinition,
      detectSupportedImageMimeTypeFromFile: path => files.detectImageMimeType(path, true),
    },
  };
}

export async function createAgentTools(cwd: string, canvas?: CanvasContext, question?: QuestionContext, parentSignal?: AbortSignal, pluginNames?: readonly string[]): Promise<ToolDefinition[]> {
  const tools: ToolDefinition[] = [];
  const names = new Set<string>();
  const choiceScope = new AsyncLocalStorage<{ answer?: string; reason: string; applied?: boolean }>();
  const choiceSchema = z.strictObject({ answer: z.string().trim().min(1).max(8000).optional(), reason: z.string().trim().min(1).max(2000) });
  const decisionQuestion: QuestionContext | undefined = question?.autonomousDecisions && !question.decisionSource ? {
    get decisionSource() {
      const choice = choiceScope.getStore();
      return choice?.answer ? { kind: "agent" as const, taskId: "chat", reason: choice.reason } : undefined;
    },
    async ask(id, request, signal) {
      const choice = choiceScope.getStore();
      if (!choice) return question.ask(id, request, signal);
      signal?.throwIfAborted();
      if (request.fields?.length || !request.options?.length) throw new Error("此决定需要用户填写或确认，不能自动处理");
      if (!choice.answer || !request.options.slice(0, -1).includes(choice.answer)) throw Object.assign(new Error("请根据已授权范围选择完整有效选项后重试"), { automaticRequest: request });
      choice.applied = true;
      return { answer: choice.answer };
    },
  } : question;
  const context = createAgentToolContext(cwd, {}, canvas, decisionQuestion, parentSignal);
  for (const item of await listTools()) {
    if (!item.enabled || pluginNames && !pluginNames.includes(item.name)) continue;
    if (item.loadError) throw new Error(`${item.displayName}：${item.loadError}`);
    const { plugin, metadata } = await loadTool(item.name);
    const config = validateToolConfig(plugin, item.config);
    const definitions = await plugin.createTools({ ...context, config });
    for (const tool of definitions) {
      if (!tool.name || typeof tool.execute !== "function") throw new Error(t`${item.displayName} 返回了无效的工具`);
      if (names.has(tool.name)) throw new Error(t`工具名称重复：${tool.name}`);
      names.add(tool.name);
      const automatic = decisionQuestion !== question && ["requestStoryApproval", "requestStoryDecision", "requestProductionDecision"].includes(tool.name);
      const parameters = tool.parameters as Record<string, any>;
      const objectFields = tool.name === "updateStoryProject" ? ["action"] : tool.name === "requestStoryDecision" ? ["decision"] : tool.name === "requestProductionDecision" ? ["data"] : [];
      if (automatic) objectFields.push("automaticChoice");
      const properties = { ...parameters.properties, ...(automatic ? { automaticChoice: z.toJSONSchema(choiceSchema, { target: "draft-07" }), manualConfirmation: { type: "boolean" } } : {}) };
      for (const field of objectFields) properties[field] = { anyOf: [properties[field], { type: "string", maxLength: 100000 }] };
      tools.push({
        ...tool,
        ...(objectFields.length ? {
          parameters: { ...parameters, properties },
          description: automatic ? `${tool.description}\n用户已开启自动处理常规决定。故事方向、故事版本以及项目内制作方案、资产设定、镜头和剪辑默认自动处理；先不传 automaticChoice 获取真实选项，再传 automaticChoice:{reason,answer}，answer 必须与选项完全一致，reason 写明选择理由。用户明确要求亲自决定时传 manualConfirmation:true。事实确认、用户满意度、模型/精度选择、发布或跨项目资产仍须人工确认。` : tool.description,
          async execute(id: string, params: unknown, signal?: AbortSignal, onUpdate?: any, toolContext?: any) {
            const values = { ...params as Record<string, any> };
            for (const field of objectFields) if (typeof values[field] === "string") {
              try { values[field] = JSON.parse(values[field]); }
              catch { throw new Error(`${field} 必须是有效的 JSON 对象`); }
            }
            const { automaticChoice, manualConfirmation, ...input } = values;
            const allowed = tool.name === "requestStoryApproval"
              || tool.name === "requestStoryDecision" && input.decision?.type === "chooseDirection"
              || tool.name === "requestProductionDecision" && ["adDirection", "approveAssets", "world", "look", "updateShot", "updateAsset", "editTimeline"].includes(input.operation);
            if (automaticChoice === undefined && (!automatic || !allowed || manualConfirmation === true)) return tool.execute(id, input, signal, onUpdate, toolContext);
            if (!automatic) throw new Error("本次消息未授权自动决定");
            if (!allowed) throw new Error("此决定不支持自动处理，请使用人工确认");
            if (manualConfirmation === true) throw new Error("不能同时请求人工确认和自动决定");
            const choice: { answer?: string; reason: string; applied?: boolean } = choiceSchema.parse(automaticChoice ?? { reason: "用户开启了自动处理常规决定" });
            let result;
            try { result = await choiceScope.run(choice, () => tool.execute(id, input, signal, onUpdate, toolContext)); }
            catch (error) {
              const request = (error as { automaticRequest?: unknown }).automaticRequest;
              if (!request) throw error;
              const details = { ...(request as object), applied: false, automaticPending: true, answer: "尚未保存，请使用 automaticChoice 选择完整选项后重试" };
              return { content: [{ type: "text" as const, text: JSON.stringify(details) }], details };
            }
            if (!choice.applied) return result;
            const details = result.details && typeof result.details === "object" ? { ...result.details, automated: true, automationReason: choice.reason } : result.details;
            return { ...result, details, content: result.content.map(item => item.type === "text" && details ? { ...item, text: JSON.stringify(details) } : item) };
          },
        } : {}),
        promptGuidelines: [
          ...(metadata.prompt ? [metadata.prompt] : []),
          ...(tool.promptGuidelines ?? []),
        ],
      });
    }
  }
  return tools.filter(tool => !["requestStoryApproval", "requestStoryDecision", "requestKeyframeApproval", "requestProductionDecision"].includes(tool.name) || names.has("askUser"));
}
