import { z } from "zod";
import { blockingScopeSchema, cameraTrajectorySchema, videoStoryboardSchema, visualModifiersSchema, referenceViewsSchema } from "@toonflow/tools-scaffold/runtime";
import { techniquePlan } from "./filmTechniques";

export type { MediaModel, MediaReference, MediaGenerationRequest, GeneratedMedia, MediaContext } from "@toonflow/tools-scaffold/runtime";
export { evaluateMotionBudget, type MotionBudgetInput, type MotionBudgetResult } from "./motionBudget";

/**
 * 肤质两条路径：资产与商业镜头要干净基准，生活与纪实镜头留极少量自然油光。
 * 统一成一条会两头不讨好——定妆图油了不能用，vlog 里全哑光又像塑料。
 * 同一个人同一场景只切换这一条，其余成像约束不动。
 */
export type SkinFinish = "clean" | "natural";

export type PromptProfile = "conciseVisual" | "timelineAV" | "structuredDirector" | "instructionImage";

export function isMidjourneyModel(modelId: string) {
  return /(?:^|[/_-])midjourney(?:[/_-]|v?\d|niji|$)/i.test(modelId.trim());
}

export function isTimelineAvModel(modelId: string) {
  return /(?:^|[/_-])(?:magi[-_.]?2|happy[-_]?wan)(?:$|[/_-])/i.test(modelId.trim());
}

/** 按目标模型解析提示词出口画像：现有模型默认走原路径，仅 Midjourney 与音画时间轴模型分流。 */
export function resolvePromptProfile(kind: "image" | "video", modelId: string): PromptProfile {
  if (isMidjourneyModel(modelId)) return "conciseVisual";
  if (kind === "video" && isTimelineAvModel(modelId)) return "timelineAV";
  return kind === "video" ? "structuredDirector" : "instructionImage";
}

/** 只用于风格/做旧启发式判断；原始正文与负面约束仍原样发送。 */
export function positivePromptText(prompt: string) {
  const authored = /REQUEST:\s*([\s\S]*?)(?=\n[A-Z][A-Z0-9]{3,}:|$)/.exec(prompt)?.[1] ?? prompt;
  return authored
    .replace(/^[ \t]*(?:FORBIDDENCHANGES|AVOID)[ \t]*[:：][^\n]*/gim, "")
    .split(/【(?:负面提示词|负面约束)】|^\s*(?:NEGATIVE(?:PROMPT)?|负面提示词)\s*[:：]/im)[0]!
    .replace(/(?:没有|无|不带|不留|不要|不出现|禁止|避免|去除|不主动|不添加|不做|不得|不能|不靠|不以|不用|非(?=动画|插画|漫画|漫剧|卡通|二次元|像素|3D|CG|写实|拼图))[^。；;\n]*/g, "")
    .replace(/\b(?:no|not|without|avoid|remove)\b[^.;\n]*/gi, "");
}

export function isStylizedPrompt(prompt: string, projectMedium = "") {
  const authored = positivePromptText(prompt);
  return stylizedMedium.test(authored) || stylizedMedium.test(projectMedium) && !/实拍|真人|照片级|photographic|photoreal|live.action/i.test(authored);
}

export const stylizedMedium = /动画|插画|漫画|漫剧|卡通|二次元|赛璐璐|像素|(?:3D|CG)\s*渲染|anime|cartoon|illustration|\b(?:(?:3d|cg) render|stylized|cel.shaded|animation)\b/i;
export const stylizedVisualBrief = "保持既定风格化画法（stylized）、色块与投影边界，依本场光源和已设计的灯光变化表现体积与遮挡。";

export const characterPerformanceDirection = "依本镜节拍表演，先让角色接收到声音、视线或接触，再按既定意图回应。脸部可读景别以眉眼、鼻翼、喉结与嘴角的克制物理变化承载情绪，视线按目标自然转移不死盯镜头；对话与近景肢体默认不过胸或自然垂放画外，武打与剧情指定大动作按原设计执行。表情、握力或重心可先后释放，承接未完成的姿势；台词、乐句、动作落点与既定停顿同步，保持选定媒介的动作幅度、节奏和有意静止，不添动作、台词或切镜。";

export const photographicVisualBrief = "保持既定媒介、身份、年龄、造型、场景光色与剧情状态，用户最新明确限制优先于旧草案。写实摄影中人物和环境共享可信的光源、遮挡与接触阴影，受光随位置和朝向自然变化；空间有前后层次，主体清晰可辨，背景按景深保留合理细节。皮肤、头发、衣料、建筑与环境各有符合景别的细节和反光；保留自然肤色差异与柔和高光，不靠磨皮、粗毛孔、脏污、雾化或过度锐化制造真实感。未明确选择时不添加可见噪点、胶片颗粒、彩噪、压缩块或随机纹理闪烁；自然细微纹理不等于噪点，不能以降噪为由抹平材质。用户选择明亮手机Vlog时保留通透日光、自然肤色、柔和阴影和生活化持机视点，不强制暗调、硬光或全哑光皮肤。";

/** 精简正向写实基底：给 Magi-2 / HappyWan 等音画时间轴模型，保质感且不挤占动作与时序注意力。 */
export const compactPhotographicBrief = "写实实拍质感，人物与环境共享统一真实光源与接触阴影，皮肤、发丝、织物与环境材质各自呈现符合景别的自然纹理与柔和高光，服饰与场景干净完整，曝光与景深自然过渡。";

/** 微胶囊正向光学词：给 Midjourney 等短提示词视觉模型，纯正向且置尾，避免否定词反向触发。 */
export function microPhotographicCues(skinFinish: SkinFinish = "clean") {
  return skinFinish === "natural"
    ? "natural skin texture with subtle sheen, stray hair strands, tactile fabric weave, grounded contact shadows"
    : "clean natural skin texture, fine hair detail, crisp fabric weave, soft optical highlight rolloff";
}

export const skinFinishes: Record<SkinFinish, string> = {
  clean:
    "人物妆面干净自然，保留既定肤色、年龄、身份、符合景别的细微纹理与自然血色差异。额头、鼻侧、两颊和嘴唇按实际光源、转向与材质呈现适度不同的光泽；轻薄底妆与颈部衔接，不把整张脸处理成统一颜色、统一粗糙度或无高光的哑光面。皮肤高光保持柔和层次，不以磨皮、锐化或额外腮红色块替代纹理和光照。眉毛、睫毛、发根与衣料保持自然细节；妆容、湿润状态和特殊妆效服从当前明确设计。不要新增伤斑、疲态、粗大毛孔、蜡质皮肤或无来源的局部色光。",
  natural:
    "人物保留既定肤色、年龄特征及符合景别的细微纹理；生活或纪实镜头允许少量自然皮脂反光和局部肤色变化，强度服从当时活动状态。眉毛、睫毛和唇纹自然可辨，不刻意添加粗大毛孔、粉底分界、厚重油膜或疲态，不以磨皮改变人物身份。雨水、汗水与潮湿只作用于头发和衣物；面部皮肤不随场景变湿，雨中人像面部至多零星水珠挂在局部，不做整脸水膜，不给额头、鼻梁、颧骨镜面高光。",
};

export const videoMotionTiming = "Motion defaults to real time. Combat and rescue use compact, continuous causal action: contact triggers response and the next movement; approach, support, transfer and withdrawal connect without idle resets. Let compatible actions overlap naturally while preserving readable contact, force, weight and consequences. Execute the full planned action chain and its visible result; do not reduce body movement, interaction or displacement to blinking, breathing or a held pose. Follow the planned framing and changes of viewing distance; keep both participants and their support/contact readable when the plan calls for it. Do not divide duration into equal action slots or stretch brief actions to fill the clip. Camera follows the action at its actual speed or stays locked; never default to slow pushes, slow pans or waiting for the camera before acting. Slow motion is allowed only for an explicitly designated beat with a clear narrative purpose or user request; resume real time afterwards, never spread it across the whole scene. Preserve explicit dialogue/music sync, planned cuts and purposeful stillness; do not add cuts, events or pauses to fill time.";

export const videoSpeechPlanning = "多人项目默认先固定每个角色的音色（跨镜头统计说话人），使用 post；readVoice 后 listMediaModels{all:true} 查已配置可用的语音和专用口型模型，不选音乐/音效模型，不使用未充值或已停用的 APIMart，不探测付费接口或自动换供应商。configureVoice 的 roles 每人唯一绑定 assetId、providerId、modelId、voice；lines 用 roleId、shotId、dialogueLineIndex 关联原句。generateAudio 必须传 voiceLineId 及保存的 providerId/modelId/prompt；省略 voice/speed/instructions 以读取已保存方案，生成只增加候选；试听后 selectVoice 采用，再 planSpeech 和专用口型。已采用且有效的配音直接复用，不重复确认或生成。仅在用户明确选择视频原生声音时，使用 creativeBrief.dialogue.mode=native 并明确传 generateAudio=true；未选择时不要自动启用视频声音。固定音色或已有采用配音使用 post：先采用并实测完整配音，绑定 audio:{mediaId,text}，按真实声音设计时长和嘴部覆盖，再处理并检查专用口型。音频参考只表示参考能力，不保证原音逐字保留，不能冒充对口型。旁白、音乐、环境声可以后期制作。缺少能力时报告具体缺项，不自动换模型、删台词、改画外音或直接给成型视频叠对白。 Measure the selected recorded speech before committing post-dub video generation: productionSpec planSpeech {shotId,bindings?:[{lineIndex,path}]} reuses current valid voiceProject selections or explicitly mapped existing audio, returns real durations and a non-overlapping local schedule without applying edits or generating media. ImportAudio then audio:{mediaId,text} binds each exact original line. Save each visible line coverage:[{start,end,description}] covering its whole speech window with the actual speaker and complete mouth visible; appearing somewhere in the shot is insufficient. Resolve internal cuts and returns before speech starts, and keep that coverage until the full line ends. PlanSpeech returns a capacity lower bound, not permission to stretch combat/rescue or move sound across shots. Reblock or create meaningful dialogue units within the established scene and causal order, preserving each complete line in its corresponding shot. Do not speed, cut words, add idle pauses, freeze/loop action or use generation handles to hide insufficient edit duration. Missing or stale voice duration/coverage blocks generation, not read-only planning. Multi-speaker projects default to per-role fixed voices and adopted recordings. Use productionSpec syncSpeech {shotId} to automatically slice speech windows, lip-sync each visible line and reassemble the full original shot, including delayed speech and multiple lines. Preserve all words, gaps and the original shot duration; never ask the user to split segments manually. Use native joint audio/video generation only when the user chooses it. Never switch an adopted fixed voice to native to bypass timing; actual sync still requires playback review. When retiming, preserve the established action order and prerequisites. A conflicting old keyframe remains unresolved input, never a reason to move an attack before its evade or invent evidence, restored power or another rescue. Check actual recording pauses rather than inferring silence from word count or total duration; do not add a second wait over a pause already in the file. Shorten only unnecessary gaps between complete recordings, never cut, speed or relocate their contents. Keep prior continuity ledger entries as context, not commands to repeat completed interactions. Align focus and framing with every visible speech window so the mouth remains readable for the whole line.";

export const videoCoveragePlanning = "Plan coverage across the scene before designing individual shots. Treat draft shot sizes, lenses and static cameras as suggestions, not locked instructions. Choose viewing distance and viewpoint for the information needed: spatial relationships and full-body movement in wider views, interaction and tactics in medium views, decisive contact or information in details, and consequential reactions in closer views. Use the useful subset in a motivated order; no fixed wide-medium-close cycle, shot-count quota or cut rate. Repeated framing must serve continuity, pressure or a deliberate viewpoint, rather than arise from copying the draft. For ongoing action, develop a readable chain of intention, physical attempt, resistance, adaptation and visible consequence using established people, props and space. Count simultaneous speech and action once on the playback timeline. Start a response at the word or contact the listener can perceive. On a reverse angle, carry the handoff from its current phase and project the same near and far landmarks and fixed light source from the new camera position. Add staging and performance detail within the established event, never new plot events, injuries, props or dialogue. A gesture or purposeful stillness can suffice when explicitly intended. Put framing, subject paths, timing, start/end states and cut reasons into the existing shot fields; planned internal cuts belong only in an explicit execution timeline, otherwise use separate shots. Preserve approved references, dialogue coverage, screen direction, action phase and requested continuous takes. A continuous take can develop framing through motivated blocking or tracking; do not add cuts or extra camera moves merely to create variety.";

/** 项目总览不重复回传每个产物的整段编译提示词；原生成记录与其余参数仍保留。 */
export function compactProductionRead<T>(value: T): T {
  if (!value || typeof value !== "object") return value;
  const result = value as Record<string, any>;
  if (typeof result.projectId !== "string" || !Array.isArray(result.shots) || !Array.isArray(result.keyframes) || !Array.isArray(result.takes)) return value;
  const compact = (item: Record<string, any>) => {
    if (!item || typeof item.meta !== "object" || !item.meta) return item;
    const { prompt, ...meta } = item.meta;
    if (meta.parameters?.request && typeof meta.parameters.request === "object") {
      const { prompt, negativePrompt, ...request } = meta.parameters.request;
      const { negativePrompt: compiledNegative, ...parameters } = meta.parameters;
      meta.parameters = { ...parameters, request };
    }
    return { ...item, meta };
  };
  return { ...result, keyframes: result.keyframes.map(compact), takes: result.takes.map(compact) } as T;
}

const relativePath = z.string().min(1).max(2048).refine(
  path => !/^[\\/]|[:\u0000-\u001f]/.test(path) && path.split(/[\\/]/).every(part => part && part !== "." && part !== ".."),
  "路径必须是工作区内的相对路径，不能包含空路径段或 ..",
);
const imageReference = z.strictObject({ path: relativePath, mimeType: z.string().regex(/^image\/[a-z0-9.+-]+$/i) });
const videoReference = z.strictObject({ path: relativePath, mimeType: z.string().regex(/^video\/[a-z0-9.+-]+$/i) });
const audioReference = z.strictObject({ path: relativePath, mimeType: z.string().regex(/^audio\/[a-z0-9.+-]+$/i) });
const shotSpecSchema = z.strictObject({
  shotSize: z.string().trim().max(40).optional().describe("景别，如 大远景/中景/近景/特写"),
  lens: z.string().trim().max(40).optional().describe("焦段与成像，如 35mm 浅景深"),
  cameraMove: z.string().trim().max(120).optional().describe("运镜及动机，如 缓慢横移跟随；无动机不动"),
  blocking: z.string().trim().max(200).optional().describe("人物调度：位置、朝向、视线、前后景关系"),
  action: z.string().trim().max(200).optional().describe("本镜可执行的动作与起止"),
  performance: z.string().trim().max(200).optional().describe("表演：目标、触发、反应，不写情绪标签"),
  lighting: z.string().trim().max(200).optional().describe("光源、方向、光比与暗部处理"),
  startState: z.string().trim().max(200).optional().describe("首帧已发生的状态"),
  endState: z.string().trim().max(200).optional().describe("本镜结束时的可见状态"),
}).optional();

const sharedFields = {
  blockingScope: blockingScopeSchema.optional().describe("独立镜头用已保存走位板的场次。正式镜头由 shotId 确定场次。"),
  visualModifiers: visualModifiersSchema.optional(),
  referenceViews: referenceViewsSchema.optional(),
  shotSpec: shotSpecSchema.describe("镜头规格。填了就不再靠散文猜景别与运镜；留空则只用 prompt"),
  purpose: z.enum(["asset", "standalone"]).optional().describe("仅无 shotId 时使用：asset 为基础资产，standalone 为用户明确要求的独立画面。已有镜头项目的正式分镜必须使用 shotId，不能标为独立图绕过规格。"),
  shotId: z.string().min(1).max(128).optional(),
  productionFingerprint: z.string().length(64).optional(),
  regenerationId: z.string().uuid().optional().describe("仅明确授权重做或新增候选时创建 UUID；同一次重做始终复用该 ID。默认复用已有镜头任务，失败不自动重发。不能为绕过复用而自动创建新 ID。"),
  providerId: z.string().regex(/^[a-z][a-zA-Z0-9]{0,95}$/),
  modelId: z.string().trim().min(1).max(256),
  prompt: z.string().trim().max(100000).default("").describe("独立素材须填写提示词；正式镜头可省略，由服务端按 shotId 和 productionFingerprint 编译，不复制长提示词。"),
  negativePrompt: z.string().max(100000).optional(),
  seed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  outputDirectory: relativePath.optional(),
  outputName: z.string().trim().min(1).max(200).optional().describe("画布显示名称，如林宁·角色设定图、客厅·日景、取钥匙·视频；仅用于命名，不改变生成内容或触发重生成。"),
  images: z.array(imageReference).max(64).optional(),
  ratio: z.string().regex(/^[1-9]\d{0,3}:[1-9]\d{0,3}$/).optional(),
};
const referenceMode = z.templateLiteral([z.enum(["image", "video", "audio"]), "Reference:", z.number()])
  .refine(value => /Reference:(?:[1-9]\d?|1\d{2}|2[0-4]\d|25[0-6])$/.test(value), "参考数量必须在 1 到 256 之间");

export const listMediaModelsSchema = z.strictObject({ all: z.boolean().optional().describe("列出可供用户选择的全部已配置媒体模型；不代表已授权切换") });
export const audioReviewSchema = z.strictObject({
  speech: z.enum(["pass", "fail", "unverified", "notApplicable"]), lipSync: z.enum(["pass", "fail", "unverified", "notApplicable"]),
  referenceMediaId: z.string().min(1).optional(), inspectionKey: z.string().length(64).optional(),
  offsetMs: z.number().finite().min(-5000).max(5000).optional(), note: z.string().trim().min(10).max(4000),
});

/** 未指定路线时直接生成声画；绑定了采用的配音后，必须按该声音处理口型。 */
export function resolveDialogueMode(shot: Record<string, any>) {
  const dialogue = shot.creativeBrief?.dialogue;
  if (!dialogue?.lines?.length) return "none";
  return dialogue.mode === "post" || dialogue.lines.some((line: { audio?: unknown }) => line.audio) ? "post" : "native";
}

export function hasDialogueReactions(shot: Record<string, any>) {
  return !!shot.creativeBrief?.dialogue?.lines?.some((line: { reactions?: unknown[] }) => line.reactions?.length);
}

export function needsLipSync(shot: Record<string, any>) {
  if (shot.creativeBrief?.dialogue?.lines?.some((line: { lipSync: string }) => line.lipSync === "visible")) return true;
  if (typeof shot.musicVideo?.lipSyncRequired === "boolean") return shot.musicVideo.lipSyncRequired;
  // ACT: 兼容旧MV明确的演唱段，新规格用显式字段；普通背景人声不推断为口型需求。
  return shot.musicVideo?.audioMode === "sourceTrack" && /演唱段|本人唱/.test(shot.musicVideo.audioDirection ?? "");
}
export function physicalInteractionPlan(shot: Record<string, any>) {
  // ACT: 旧镜头仍用文本筛查；结构化事件只定义观察窗口，不能证明生成结果符合物理。
  const interaction = /放[进入回到在]|插[进入回在]|塞[进入回]|收[进入回]|取出|拿[起出]|抽出|拔出|装入|倒入|倒出|倾倒|递给|递交|接过|放下|摆放|搁在|立在|铺平|展开|对折|折叠|撕|剥|拧开|调整肩带|拉着.{0,8}行李|\b(?:insert|pour|place|grasp|handover|fold|unfold|peel|tear)\b|\b(?:put|slide|push|pull|take|hand)\b.{0,40}\b(?:into|inside|onto|out of|over|to)\b/i;
  const timeline = shot.camera?.design?.timeline ?? shot.musicVideo?.timeline ?? [];
  const events = shot.interactions ?? [];
  const required = events.length > 0 || interaction.test([shot.action, shot.performance?.gesture, ...timeline.map((beat: any) => beat.description)].join(" "));
  const duration = Number(shot.generationDuration ?? shot.duration);
  const ranges: { start: number; end: number }[] = timeline.filter((beat: any) => interaction.test(beat.description ?? "") && Number.isFinite(beat.start) && Number.isFinite(beat.end)
    && beat.start >= 0 && beat.end > beat.start && Number.isFinite(duration) && beat.start < duration)
    .map((beat: any) => ({ start: beat.start as number, end: Math.min(beat.end, duration) }));
  const instruction = required ? "从本镜既定接触状态开始。按指定施力来源表现物体的响应，原本只承托或贴靠的手保持接触方式；只执行本镜写明的接近、形变、交接或释放。刚性部件保持形状，柔性材质按受力方向变化，遮挡前后保持持物与承托关系。未到揭示时刻的内容保持遮蔽。" : "";
  return { required, contactTimes: events.map((event: any) => event.contactAt as number), ranges: events.length ? events.map((event: any) => ({ start: event.start, end: event.end })) : ranges,
    instruction: instruction + (events.length ? `\nExecute these contact events in local seconds; preserve each named participant, support and visible result: ${JSON.stringify(events)}` : "") };
}

export function shotSoundDirection(shot: Record<string, any>) {
  if (shot.musicVideo) return "";
  const sound = shot.creativeBrief?.sound ?? shot.advertising?.sound;
  return sound ? `本镜环境声与动效：${sound}。仅在本镜实际发生的声源动作处发声，保留指定底声；不补演前镜声响或添加未安排的人声、配乐。` : "";
}

export const cameraDirectionPlanning = "每镜先设计起幅、触发、主体路径、相机路径和结束构图，明确最终必须留在画内的主体及部位；固定机位是有效设计。camera.design.cameraPath与唯一执行时间线是运镜执行依据，camera.motion及technique须同步一致，不保留默认static与推进冲突、不混用背后跟拍与后退跟拍，不用手腿等含混部位或不存在的双人构图。technique会发送给模型，写当前镜头实际方法，不堆术语。时间线存在时timing只作制作记录，运动触发与停止秒数必须写入时间线。生成前读compiled.prompt核对起幅、路径、目标部位、停止点和参考的真实控制能力，修正规格后再编译；不能用优先级声明掩盖冲突。生成后完整播放，按motionPlan的cameraStart/cameraPath/cameraEnd记录实际时间点与构图差异，目标部位出画或落点错误不能记通过。正式选片沿用明确采用版本，不以任务最后完成代替选择。";

export const shotContinuityPlanning = "先把场景组织为刺激、行动、结果和反应，再拆成有观看理由的镜头。每镜保存 continuity:{mode,reason,visual,audio}：opening仅序列首镜；continuous为同机位连续动作，coverage为换机位/正反打/反应，二者须用continuityFromShotId指定更早的承接镜头；parallel为平行叙事，可指定本支线更早镜头；ellipsis为时空跳跃；montage为意象/音乐关联。后三者不能机械继承成片紧邻镜头的状态。reason说明为什么此处切与新信息的因果，visual写动作阶段、视线、空间或视觉母题，audio写声音如何跨切点或明确无声，不新增对白。关键剪点先成对设计：选一个观众要跟随的接触点、轮廓、视线或声音。前镜 camera.design.end 写剪出时可见的动作阶段与方向，后镜 camera.design.start 写从哪一阶段、哪个位置接入；产品使用镜在 interactions 的 force、support、endState 中说明谁在施力、谁只承托，以及材质实际怎样变化。声音引发反应时，在 continuity.audio 写剪点前后次序，在 creativeBrief.sound 分镜写本镜实际声源、次数或仅底声；让落物镜负责撞击，反应镜只提供反应。同一事件的全景和细节可留重叠素材，剪入后动作只发生一次。跨场匹配只延续选定线索。先规划整场、核对分镜图的空间与起态，授权内由助手完成，不再让用户确认技术字段。continuous等待前镜已采用且审看的真实视频，productionSpec(continuationFrame)从实际剪出位置取接戏帧，检查采用后作为本镜真实首帧；coverage按共享空间换机位，不复制前镜构图，其视频仍要等承接状态有效。只并行生成没有实际接戏依赖的素材。提示词只执行本镜动作，切镜动机及声音桥留给剪辑，不生成额外场景。镜内稍后才出现的出镜资产写入 initiallyHiddenAssetIds，在 camera.design.start 写明此前看得见什么。听到某个词才有反应时，在对应 creativeBrief.dialogue.lines[].reactions 绑定 listenerId、原词 cue 及可见的 before、after。生成时长与实际剪入时长分开，避免每段重新起势、完整收尾；用现有readEdit/previewCut/set_cut/soundBridge按实际素材完成连接，禁止靠批量溶解遮盖事件断裂。原声多出音乐、人声或重复撞击时，先保留合格画面；无须保留同期对白的镜头，可在剪辑中替换问题声音，用同场底声铺过剪点、把一条独立动效对准实际接触帧。须保留同期人声时只处理可分离的音轨。未连播看听不能宣称接缝合格，粗剪不等于完成作品。";

export function qualityReviewPlan(shot: Record<string, any>, type: "keyframe" | "take" = "take") {
  const duration = Number(shot.generationDuration ?? shot.duration);
  const lines = shot.creativeBrief?.dialogue?.lines ?? [];
  const reactionCues = lines.flatMap((line: { reactions?: { cue: string; listenerId: string; before: string; after: string }[] }, index: number) =>
    (line.reactions ?? []).map(reaction => `第${index + 1}句“${reaction.cue}”，听者 ${reaction.listenerId} 从“${reaction.before}”到“${reaction.after}”`));
  const speech = type === "take" && (needsLipSync(shot) || lines.length > 0);
  const interaction = physicalInteractionPlan(type === "keyframe" ? { ...shot, camera: undefined, musicVideo: undefined, interactions: undefined } : shot);
  const techniques = techniquePlan(shot, type === "keyframe" ? "image" : "video");
  const techniqueMotion = techniques.some(item => item.stages.includes("video") && !item.stages.includes("image"));
  const motionBeats = type === "take" ? shot.camera?.design?.timeline ?? shot.musicVideo?.timeline ?? [] : [];
  const cameraDesign = shot.camera?.design;
  const startingFrame = type === "keyframe" && cameraDesign?.start ? {
    state: cameraDesign.start,
    initiallyHiddenAssetIds: shot.initiallyHiddenAssetIds,
    criterion: "逐人核对实际首帧的视线对象、手部任务、姿势、持物与受光，检查标记为稍后入画的人物或道具是否提前出现，只表现触发前起点；不能提前画出抬眼、停手、微笑等后续反应。起态冲突先修关键帧或修订本镜设计，不把文字计划当图像已执行。",
  } : undefined;
  // ACT: 检查点从同一执行规格生成，不推断动作是否合格；每项仍须真实播放观察，未观察不填通过。
  const checkpoints: { id: string; start: number; end: number; criterion: string }[] = type === "take" ? [
    ...(shot.continuity && Number.isFinite(duration) && duration > 0 ? [
      { id: "continuityStart", start: 0, end: Math.min(1, duration), criterion: `跨镜入口 ${shot.continuity.mode}：${shot.continuity.visual}；动机：${shot.continuity.reason}。${shot.continuityFromShotId ? `对照来源镜头 ${shot.continuityFromShotId} 的已采用素材在实际剪出点的画面，` : "按本镜已定时空与事件，"}检查可见的动作阶段、视线对象、持物手与反应触发，反打按本场固定地标核对新机位左右；不能用计划或单张参考冒充实际承接。` },
      { id: "continuityEnd", start: Math.max(0, duration - 1), end: duration, criterion: `记录剪出处可见的动作落点、持物归属和尚未完成的行动，核对 ${cameraDesign?.end ?? shot.action}；不用多余停顿或人物复位结束每段，声音连接留待时间线连播核对：${shot.continuity.audio}` },
    ] : []),
    ...(cameraDesign && Number.isFinite(duration) && duration > 0 ? [
      { id: "cameraStart", start: 0, end: Math.min(0.5, duration), criterion: `起幅：${cameraDesign.start}。核对实际观看方向、景别与画内主体，不能只凭参考图判定。` },
      { id: "cameraPath", start: 0, end: duration, criterion: `观看目的：${cameraDesign.purpose}；相机路线：${cameraDesign.cameraPath}；技法：${cameraDesign.technique}。对照唯一执行时间线检查触发、方向与停止点，区分主体移动与相机移动；固定镜头检查是否漂移。记录观众何时实际看到${shot.creativeBrief?.visualPayoff ?? "本镜的观看重点"}，是否提前泄露或未能看清；遮挡、景深和调度须让既定信息可读，路线到位不等于叙事成立。` },
      { id: "cameraEnd", start: Math.max(0, duration - 0.5), end: duration, criterion: `结束构图：${cameraDesign.end}。检查目标主体及部位是否完整可见、是否到达并停在预定落点；${(cameraDesign.acceptance ?? []).join("；")}` },
    ] : []),
    ...(lines.length && Number.isFinite(duration) && duration > 0 ? [{
      id: "dialoguePerformance", start: 0, end: duration,
      criterion: `逐句对照当前 creativeBrief.dialogue.lines 的 ${lines.length} 句原文、说话人和发声窗口，记录实际时间。检查说话者身体任务是否抢台词；画内听者按实际获得的信息回应，记录关键词与反应的真实时间点、视线及手部或姿态证据。核对镜尾余波；不以嘴动、动作数量或抽帧判完整表演通过。对白时段是窗口，不要求拖长发音填满；有意停顿按设计判断。${reactionCues.length ? `逐项记下实际听清词和第一次明确反应的两个时刻：${reactionCues.join("；")}。抢拍须修订。` : ""}`,
    }] : []),
    ...motionBeats.map((beat: any, index: number) => ({ id: `beat${index}`, start: beat.start, end: beat.end,
      criterion: `${beat.description}；${beat.transition === "cut" ? "检查切点前后姿态、持物、视线和运动方向" : "检查动作持续推进，无无故停顿、复位或隐藏切镜"}` })),
    ...(shot.interactions ?? []).map((event: any, index: number) => ({ id: `contact${index}`, start: event.start, end: event.end,
      criterion: `${event.assetIds.join("、")}：${event.approach} → ${event.contactAt}s ${event.contact}；核对实际施力者、受力方向与材质响应 ${event.force}；承托 ${event.support}；释放 ${event.release}；结果 ${event.endState}` })),
    ...(shot.creativeBrief?.combat?.beats ?? []).map((beat: any, index: number) => ({ id: `combat${index}`,
      start: motionBeats[beat.timelineIndex]?.start ?? 0, end: motionBeats[beat.timelineIndex]?.end ?? duration,
      criterion: `${beat.attackerId} → ${beat.defenderId}：${beat.action} → ${beat.reaction} → ${beat.endState}；其他人物 ${beat.supportingAction}。检查因果、速度、位移、遮挡及接触，不能以身份稳定代替动作达标。` })),
  ] : [];
  const motion = motionBeats.length > 0 || interaction.required || techniqueMotion || shot.creativeBrief?.kind === "combat" || /手指|双手|握住|递给|抓握|打斗|搏斗|救援|救起|承托|转移伤者|hand|grasp|fight|rescue/i.test([shot.action, shot.performance?.gesture].join(" "));
  const visual = motion || techniques.length > 0 || !shot.camera?.shotSize || /^(?:ECU|CU|MCU)$/i.test(shot.camera?.shotSize ?? "") || /近景|特写/.test(shot.camera?.shotSize ?? "")
    || !!shot.inspectionRegion;
  // ACT: 分级只安排检查投入，不据此宣称质量通过；未知景别进入重点档。明确的演唱无逐句时间时覆盖整段。
  const tier = speech ? "speech" : visual || !shot.camera?.shotSize ? "visual" : "basic";
  const speechRanges: { start: number; end: number }[] = speech ? (needsLipSync({ ...shot, creativeBrief: undefined }) ? [{ start: 0, end: duration }] : lines.map((line: any) => ({ start: line.start, end: line.end }))) : [];
  return { tier, sampleCount: tier === "basic" && !techniques.length ? 3 : 8, fullPlayback: type === "take", techniques, startingFrame,
    visualTarget: { intent: shot.creativeBrief?.intent, payoff: shot.creativeBrief?.visualPayoff, camera: shot.camera, lighting: shot.lighting, realism: shot.realism,
      criterion: "分别核对故事与维护状态是否正确，以及实际材质、主体曝光、肤色、高光、景深与构图主次是否达到当前Look和真实参考。关键帧核对触发前观看关系，不要求提前完成后续揭示；视频记录信息出现、行动后果与反应的实际时点，比较人物转向或移动时与环境共享的光照、衣料和接触影。画面整洁、无变形或色板相似不等于质感达标；参考未看或缺失须明确未验证，不能默认通过。" },
    checks: type === "take" ? ["surface", "imaging", "world", "motion", "cinematic"] : ["surface", "imaging", "world", "cinematic"], speechRanges, interaction,
    motionPlan: type === "take" ? { mode: shot.camera?.design?.mode, beats: motionBeats, checkpoints, note: "逐段对照实际身体任务、接触结果、位移与接点；singleTake的节拍边界不能跳切或复位。完整播放后用 motionReview 逐项记录实际时间点、观察与 pass/revise/unverified；计划不是观察证据，未检查保持未验证。" } : undefined };
}

export function finalReviewFields(kind: string, lipSync: boolean, music: boolean) {
  return [
    ["surface", "皮肤、头发与商品材质"], ["motion", "肢体、动作受力与手物接触"],
    ["lighting", "场景光源、曝光与光色"], ["continuity", "人物、服装、空间与动作阶段连续"],
    ["sound", "按原声核对声源、接触与声响的先后、跨切重复及意外人声配乐"], ["narrative", "事件、信息或关系推进"],
    ["performance", "角色目的、触发、反应与调度"], ["dialogueCoverage", "原文台词、说话人与声音通道"],
    ["editing", "节奏、留白与邻镜连接"], ["composition", "构图与视觉主次"], ["color", "整片色调、肤色与产品本色"],
    ...(lipSync ? [["lipSync", "画内对白或演唱的逐字口型"]] : []),
    ...(["adfilm", "brandFilm", "shortDramaCommerce"].includes(kind) ? [["emotion", "情绪与创意表达"], ["product", "产品证明、识别与品牌记忆"]] : []),
    ...(kind === "shortDramaCommerce" ? [["hook", "开场观看期待与持续推进"], ["reversal", "反转前因、信息揭晓与情绪兑现"], ["productIntegration", "商品出现与人物行动、剧情转折的衔接"]] : []),
    ...(kind === "musicFilm" || music ? [["musicAlignment", "原曲、乐句、演唱与画面同步"], ["musicProgression", "主副歌层次、视觉母题的发展与回收"]] : []),
  ].map(([id, label]) => ({ id, label }));
}

export const reviewedSegmentsSchema = z.array(z.strictObject({ start: z.number().finite().nonnegative(), end: z.number().finite().positive() }).refine(range => range.end > range.start)).max(80).default([]);

export function coversSpeechRanges(required: { start: number; end: number }[], reviewed: { start: number; end: number }[]) {
  return required.length > 0 && required.every(range => {
    if (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.end <= range.start) return false;
    let end = range.start;
    for (const part of [...reviewed].sort((a, b) => a.start - b.start)) {
      if (!Number.isFinite(part.start) || !Number.isFinite(part.end) || part.end <= part.start) return false;
      if (part.start <= end + 0.001 && part.end > end) end = part.end;
    }
    return end >= range.end - 0.001;
  });
}

export const agentReviewSchema = z.strictObject({
  targetType: z.enum(["keyframe", "take"]),
  targetId: z.string().min(1),
  authorization: z.string().trim().min(1).max(2000).describe("引用用户已明确给予的自主审阅授权原话，不能自行编造。短授权同样有效。"),
  note: z.string().trim().min(10).max(8000),
  frameTimes: z.array(z.number().finite().nonnegative()).max(600).default([]),
  reviewedSegments: reviewedSegmentsSchema.describe("实际看听的局部区间，单位秒；覆盖本镜全部发声区间才可用于声音检查，不能把计划区间当作已看听"),
  fullPlayback: z.boolean().default(false).describe("只有实际完整播放当前视频后才为true，抽帧不能替代看听"),
  observedStateDelta: z.record(z.string(), z.json()).optional().describe("实际观察到的镜尾状态变化，沿用 intendedStateDelta 分组但不得照抄计划；无变化传 {}。完整视频检查通过且提供实际末态时采用为正式镜头，并传递给后镜"),
  audioReview: audioReviewSchema.optional().describe("对白/演唱须按真实完整看听记录声音和逐字口型。帧图不能证明同步，未听未看不填pass"),
  techniqueReview: z.array(z.strictObject({ id: z.string().min(1), verdict: z.enum(["pass", "revise", "unverified"]), note: z.string().trim().min(10).max(2000) })).max(8).optional().describe("选用技法的视频须逐项对照检查计划，完整播放后记录实际证据；不能用检索结果或提示词冒充通过"),
  motionReview: z.array(z.strictObject({ id: z.string().min(1), verdict: z.enum(["pass", "revise", "unverified"]), note: z.string().trim().min(10).max(2000) })).max(150).optional().describe("视频按检查计划 motionPlan.checkpoints 的 id 逐项记录实际时间点和动作/空间/接触结果；完整播放后才能 pass，未确认的项目填 unverified。批量由助手记录，不逐项向用户确认。"),
  creativeReview: z.strictObject({ events: z.array(z.strictObject({ quote: z.string().min(1).max(500), evidence: z.enum(["direct", "inferred", "unverified"]), start: z.number().finite().nonnegative().nullable(), end: z.number().finite().nonnegative().nullable(), verdict: z.enum(["pass", "revise", "unverified"]), note: z.string().trim().min(1).max(2000) })).max(1000).optional(), verdict: z.enum(["pass", "revise"]), styling: z.string().trim().min(10).max(2000), staging: z.string().trim().min(10).max(2000), visual: z.string().trim().min(10).max(2000) }).optional().describe("有creativeBrief时必填。verdict只能为pass或revise。styling、staging、visual各至少10字；对照plan.visualTarget、当前Look和实际参考，visual写真实材质、曝光、光色、空间层次的比较及未验证项，不能把整洁或无变形当质感达标。关键帧对照plan.startingFrame写实际视线、手部任务和触发前起态。视频按motionPlan检查完整动作和对白反应，不能仅复述计划。"),
  observations: z.array(z.strictObject({
    kind: z.enum(["creativeMismatch", "anatomy_failure", "wardrobe_drift", "plastic_surface", "imaging_failure", "temporal_drift", "performance_failure", "hand_artifact", "face_artifact", "identity_drift", "composition_off", "motion_physics", "scene_structure", "color_shift", "capability_mismatch", "deliveryResolution", "deliveryUnverified", "logo_distortion"]),
    note: z.string().min(1),
  })).max(40).default([]).describe("仅记录实际缺陷，无缺陷传 []，正常表现写入 note。严重缺陷会阻止采用，重复提交不能消除旧缺陷。"),
});
export const imageGenerationSchema = z.strictObject({
  ...sharedFields,
  candidateDirection: z.strictObject({ pose: z.string().trim().max(1000), composition: z.string().trim().max(1000) }).optional().describe("镜头候选的姿势与构图变化；不改变镜头规格、身份和已锁定参考。须逐版预览后提交。"),
  localRepair: z.strictObject({
    keyframeId: z.string().min(1), kind: z.enum(["face_artifact", "hand_artifact", "anatomy_failure", "plastic_surface"]),
    target: z.strictObject({ assetId: z.string().min(1).optional(), region: z.string().trim().min(1).max(500) }).optional(),
    note: z.string().trim().max(2000).optional(),
  }).optional().describe("精修已有镜头关键帧：须同时传 shotId，target 写实际对象和部位。原图作为唯一输入，只生成新候选；先 compile，generate 复用同一请求与指纹。不是蒙版编辑。"),
  purpose: z.enum(["asset", "standalone", "storyboard"]).optional().describe("storyboard 仅用于用户明确要求的多格分镜总览；须发送已采用的人物与武器参考，仅用于构图和动作规划。正式镜头按 shotId 独立生成高清关键帧，不把总览或裁格放大图直接当正式主帧。"),
  size: z.string().trim().min(1).max(64).optional(),
  quality: z.string().trim().min(1).max(64).optional().describe("图片画质档位（如 high），仅按供应商支持的值传入；与 size 输出尺寸不同。"),
});
export const videoGenerationSchema = z.strictObject({
  storyboard: videoStoryboardSchema.optional(),
  cameraTrajectory: cameraTrajectorySchema.optional(),
  imageAndCameraOnly: z.boolean().optional(),
  ...sharedFields,
  videos: z.array(videoReference).max(64).optional(),
  audios: z.array(audioReference).max(64).optional(),
  firstFrame: imageReference.optional(),
  lastFrame: imageReference.optional(),
  resolution: z.string().trim().min(1).max(64).optional(),
  duration: z.number().finite().positive().max(3600).optional(),
  durationReason: z.string().trim().min(3).max(500).optional().describe("低于当前分辨率最大生成时长时必填：用户指定短样片、段落收尾、必要换场/参考/接戏边界或局部修复的具体依据；不得为默认6秒/10秒编造理由。"),
  generateAudio: z.boolean().optional().describe("需要视频模型原生生成对白、口型或环境声时明确传 true；使用独立配音或需要静音时传 false。原生声音须实际检查，音频参考不保证复用原句或固定音色。"),
  mode: z.union([
    z.enum(["singleImage", "startEndRequired", "endFrameOptional", "startFrameOptional", "text"]),
    z.array(referenceMode).min(1).max(3),
    // 部分工具调用模型会把联合类型中的数组编码为 JSON 字符串；规范化后仍逐项校验，不接受任意模式。
    z.string().max(256).startsWith("[").endsWith("]").transform((value, ctx) => {
      try {
        return JSON.parse(value);
      } catch {
        ctx.addIssue({ code: "custom", message: "多参考模式必须是有效的 JSON 数组" });
        return z.NEVER;
      }
    }).pipe(z.array(referenceMode).min(1).max(3)),
  ]).optional().describe("单图等模式传枚举字符串；多参考模式优先传真实数组，如 [\"imageReference:15\",\"audioReference:3\"]，也兼容该数组的 JSON 字符串。具体值须与 listMediaModels 一致。"),
});
export const audioGenerationSchema = z.strictObject({
  videos: z.array(videoReference).max(1).optional().describe("Seed Audio 1.5 按视频配声使用一段参考视频"),
  audioPurpose: z.enum(["speech", "narration", "music", "soundEffect"]).optional().describe("音轨用途：镜头对白用 speech，独立画外旁白用 narration，纯配乐用 music，音效用 soundEffect"),
  voiceLineId: z.string().uuid().optional().describe("固定角色配音必须传 voiceProject 的台词ID；服务端按已保存角色校验供应商、模型、音色、原文及表演，不跟随音乐默认模型"),
  audioParameters: z.record(z.string().min(1).max(100), z.union([z.string().max(20000), z.number().finite(), z.boolean()])).refine(value => Object.keys(value).length <= 40, "音频参数最多 40 项").optional().describe("仅使用供应商已同步参数定义中的额外音频参数，例如音乐的 lyrics、instrumental、duration。不能覆盖 model、text、prompt、音色或格式等已有字段。"),
  providerId: sharedFields.providerId,
  modelId: sharedFields.modelId,
  prompt: z.string().trim().min(1).max(100000).describe("Seed Audio 1.5 场景提示包含时间点、表演和逐字台词，纯 BGM 指定无对白和人声；其他语音模型只写实际要念的完整台词，不夹入说话人介绍、声音描述或表演指令；表演写 instructions 并核实模型支持。音乐/音效模型写对应内容提示。"),
  outputDirectory: sharedFields.outputDirectory,
  audios: z.array(audioReference).max(64).optional(),
  instructions: z.string().trim().max(2000).optional().describe("固定角色配音建议省略，服务端自动拼接已保存的角色说话习惯、情绪和表演；显式提供时须完全一致"),
  voice: z.string().trim().min(1).max(256).optional().describe("固定角色配音省略时读取已保存音色，不使用供应商默认音色"),
  speed: z.number().finite().positive().optional().describe("固定角色配音省略时读取该句已保存语速，不默认重置为1"),
  volume: z.number().finite().optional(),
  format: z.string().trim().min(1).max(64).optional(),
  sampleRate: z.number().int().positive().optional(),
});
