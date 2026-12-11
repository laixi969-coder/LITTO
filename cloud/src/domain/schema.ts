import { z } from "zod";
import { findFilmTechnique } from "@toonflow/tool-media-generation/filmTechniques";
import { castingAgeGroups, castingGenders } from "@toonflow/tool-media-generation/characterCasting";
import { bad } from "../util.ts";

export const SCHEMA_VERSION = 1;

export const ROLES = ["IDENTITY", "GEOMETRY", "WARDROBE", "ENVIRONMENT", "COMPOSITION", "LIGHTING", "LOOK", "PERFORMANCE", "CAMERA_MOTION", "START_FRAME", "END_FRAME", "AUDIO", "DEPTH", "PANORAMA"] as const;
export const ASSET_TYPES = ["Character", "Wardrobe", "Environment", "Prop", "Product", "Vehicle", "Creature", "Custom"] as const;
export const LOCK_LEVELS = ["LOCK", "CONTROL", "ALLOW", "RANDOM"] as const;
export const NARRATIVE_FUNCTIONS = ["Establish", "Reveal", "Reaction", "Contrast", "Transition", "Match", "Rhythm"] as const;

/**
 * 中性气质标签（骨皮形神的可执行化）。
 * 每维两极，只描述观感与节奏，不指向性别、年龄、职业或族群；
 * 用途是检索、去重与快速锁定方向，不作为生成时的强制条件。
 */
export const PERSONA_AXES = ["bearing", "gaze", "focus", "rapport"] as const;
export const PERSONA_POLES = ["poised", "liveliness", "striking", "enduring", "focused", "relaxed", "distant", "familiar"] as const;
export const personaTagSchema = z.object({
    bearing: z.enum(["poised", "liveliness"]).optional(),
    gaze: z.enum(["striking", "enduring"]).optional(),
    focus: z.enum(["focused", "relaxed"]).optional(),
    rapport: z.enum(["distant", "familiar"]).optional(),
}).strict();
export type PersonaTags = z.infer<typeof personaTagSchema>;

/** 观测到的可信度硬伤；用于候选排序，不作为审美判断。 */
export const personaDefectSignals = ["anatomy", "identity", "material", "composition"] as const;


export const worldSchema = z.object({
    era: z.string().default(""), locationLogic: z.string().default(""), architecture: z.string().default(""), culture: z.string().default(""),
    weather: z.string().default(""), time: z.string().default(""), material: z.string().default(""), physics: z.string().default("real-world"),
    realism: z.string().default("photographic"), environmentalConstraints: z.array(z.string()).default([]),
});

export const lookSchema = z.object({
    contrast: z.string().default(""), saturation: z.string().default(""), palette: z.array(z.string()).default([]), skinTone: z.string().default(""),
    blackLevel: z.string().default(""), highlightRolloff: z.string().default(""), shadowBehavior: z.string().default(""), grain: z.string().default(""),
    halation: z.string().default(""), bloom: z.string().default(""), lensCharacter: z.string().default(""), texture: z.string().default(""),
    sharpnessPhilosophy: z.string().default(""), colorReferenceIds: z.array(z.string().min(1)).max(8).default([]).describe("当前项目的图片 reference ID，用于实际生图输入与质感对照；不是媒体 ID"),
});

export const castingSchema = z.object({ gender: z.enum(castingGenders).optional(), ageGroup: z.enum(castingAgeGroups).optional() }).strict();

export const assetInput = z.object({
    type: z.enum(ASSET_TYPES), name: z.string().min(1).max(120),
    description: z.string().default(""),
    attributes: z.object({
        characterLook: z.boolean().optional(),
        identityDescription: z.string().max(4000).optional(),
        casting: castingSchema.optional(),
        characterDirection: z.object({
            speech: z.string().trim().max(2000), behavior: z.string().trim().max(2000),
            relationships: z.string().trim().max(2000).default(""),
        }).strict().optional(),
    }).catchall(z.any()).default({}),
    /** 中性气质标签；仅用于检索去重，不强制写入生成提示词。 */
    personaTags: personaTagSchema.optional(),
    references: z.array(z.string()).default([]), // reference ids
    invariants: z.array(z.string()).default([]),
    allowedVariations: z.array(z.string()).default([]),
    forbiddenChanges: z.array(z.string()).default([]),
});

export const referenceCropSchema = z.object({
    x: z.number().finite().nonnegative(), y: z.number().finite().nonnegative(),
    width: z.number().finite().positive(), height: z.number().finite().positive(),
    unit: z.enum(["normalized", "pixels"]).default("normalized"),
}).strict().refine(crop => crop.unit === "pixels"
    ? [crop.x, crop.y, crop.width, crop.height].every(Number.isInteger)
    : crop.x + crop.width <= 1 && crop.y + crop.height <= 1, "裁切区域须在图内，像素坐标须为整数");

export const bindingInput = z.object({
    referenceId: z.string(), role: z.enum(ROLES), weight: z.number().min(0).max(1).default(1),
    lockLevel: z.enum(LOCK_LEVELS).default("CONTROL"), crop: referenceCropSchema.nullable().optional(), notes: z.string().optional(),
});

const actionTimelineSchema = z.array(z.object({
    editId: z.string().trim().min(1).max(120).optional().describe("源剪辑镜号；一个生成段可包含多个剪辑镜头，同一镜号可跨多个动作节拍"),
    start: z.number().finite().nonnegative(), end: z.number().finite().positive(),
    description: z.string().trim().min(1).max(4000),
    foreground: z.string().max(2000).optional(), background: z.string().max(2000).optional(),
    lensMm: z.number().finite().positive().max(2000).optional(), aperture: z.number().finite().min(0.5).max(64).optional(),
    cameraMove: z.string().max(2000).optional(),
    transition: z.enum(["continuous", "cut"]).optional(),
}).strict()).min(1).max(120).superRefine((items, context) => {
    items.forEach((item, index) => {
        if (item.end <= item.start || Math.abs(item.start - (index ? items[index - 1].end : 0)) > 0.000001) {
            context.addIssue({ code: "custom", path: [index], message: "动作节拍须从0连续排列，无空隙、重叠或倒序" });
        }
        if (!index && item.transition === "cut") context.addIssue({ code: "custom", path: [index, "transition"], message: "首个节拍没有镜内前镜，不能标记切镜" });
    });
});

export const cameraSchema = z.object({
    design: z.object({
        mode: z.enum(["singleTake", "multiShot"]).optional().describe("singleTake为本生成段内连续镜头，multiShot允许明确标记的镜内切镜；不代表多段拼接是真正一镜到底"),
        timeline: actionTimelineSchema.optional().describe("剧情和广告的唯一执行节拍，description写身体任务、路径、接触结果与构图变化；MV沿用musicVideo.timeline，不同时填写两份"),
        technique: z.string().max(200), purpose: z.string().max(2000).describe("为什么在此时从此位置观看，什么事件引导注意或揭示信息；固定机位同样有效，不能用运镜术语代替目的"),
        start: z.string().max(2000), end: z.string().max(2000),
        subjectPath: z.string().max(2000), cameraPath: z.string().max(2000),
        timing: z.string().max(2000).describe("本镜局部秒数，从0到本镜duration；不使用整段全局秒数。与action、performance及combat节拍一致，跨镜动作从前镜真实末态接续"), cut: z.string().max(2000),
        invariants: z.array(z.string().max(500)).max(30),
        acceptance: z.array(z.string().max(500)).max(30),
        fallback: z.string().max(2000),
    }).strict().optional(),
    shotSize: z.string().default("MS"), position: z.string().default(""), height: z.string().default("eye level"), angle: z.string().default("neutral"),
    lensMm: z.number().finite().positive().max(2000).default(35), focus: z.string().default(""), depth: z.string().default(""), motion: z.string().default("static"), motivation: z.string().default(""),
    axisCrossing: z.string().default(""),
    side: z.enum(["A", "B", "none"]).default("none"), // which side of the 180° axis
    screenDirection: z.enum(["left", "right", "none"]).default("none"),
    // 360° view into the Environment panorama (optional so existing shots stay valid)
    viewYaw: z.number().min(-180).max(180).optional(), viewPitch: z.number().min(-90).max(90).optional(), viewFov: z.number().min(10).max(140).optional(),
});
export const lightingSchema = z.object({
    worldSource: z.string().default(""), directionSpace: z.enum(["screen", "world"]).default("screen"),
    motivatedLight: z.string().default(""), key: z.string().default(""), fill: z.string().default(""), negativeFill: z.string().default(""),
    practicals: z.array(z.string()).default([]), exposure: z.string().default(""), keyDirection: z.enum(["left", "right", "front", "back", "top", "none"]).default("none"),
    timeOfDay: z.string().default(""), colorTemp: z.string().default(""),
});

export const freedomMapSchema = z.object({
    LOCK: z.array(z.string()).default([]), CONTROL: z.array(z.string()).default([]), ALLOW: z.array(z.string()).default([]), RANDOM: z.array(z.string()).default([]),
});

export const musicVideoSchema = z.object({
    audioMode: z.enum(["sourceTrack", "generated", "silent"]),
    audioDirection: z.string().trim().min(1).max(8000),
    sourceStart: z.number().finite().nonnegative().optional(),
    sourceMediaId: z.string().min(1).max(128).optional().describe("当前项目已导入的原曲音频；sourceStart 对应镜头本地 0 秒，剪辑实际按此入点排轨"),
    lipSyncRequired: z.boolean().optional().describe("画内人物唱歌时为true，旁白或画外歌曲为false；必须对采用声音检查逐字口型"),
    timeline: actionTimelineSchema,
}).strict().superRefine((value, context) => {
    if (value.audioMode === "sourceTrack" && value.sourceStart === undefined) {
        context.addIssue({ code: "custom", path: ["sourceStart"], message: "使用原曲须记录本段对应的歌曲起点秒数" });
    }
    value.timeline.forEach((item, index) => {
        const previousEnd = index ? value.timeline[index - 1].end : 0;
        if (item.end <= item.start || Math.abs(item.start - previousEnd) > 0.000001) {
            context.addIssue({ code: "custom", path: ["timeline", index], message: "MV 时间块须从 0 连续排列，无空隙、倒序或重叠，且结束晚于开始" });
        }
    });
});

const directionText = z.string().trim().min(1).max(2000);
export const creativeBriefSchema = z.object({
    kind: z.enum(["combat", "performance", "establishing", "product"]),
    intent: directionText.describe("本镜使观众理解或感受到什么、既定行动带来什么变化；氛围与非剧情段按自身目标，不擅加反转"),
    sound: directionText.optional().describe("本镜实际环境声与动效，包括声源、触发、次数或仅保留的底声；跨镜剪辑安排写 continuity.audio"),
    visualPayoff: directionText.describe("实际要看清的证据、互动或视觉关系及揭示时机；关键帧只准备触发前观看关系，不提前呈现后续结果"),
    combat: z.object({
        dramaticTurn: directionText,
        signature: directionText,
        coverage: directionText,
        beats: z.array(z.object({
            timelineIndex: z.number().int().min(0).max(119).optional().describe("对应唯一执行时间线的零起始节拍序号；攻防设计不另建秒数，正式生成前必须绑定"),
            attackerId: directionText, defenderId: directionText,
            action: directionText, reaction: directionText, endState: directionText,
            supportingAction: directionText,
        }).strict()).min(1).max(12),
    }).strict().optional(),
    dialogue: z.object({
        mode: z.enum(["native", "post"]).default("native").describe("单人且无固定音色要求时默认native；项目有多个说话人时统一走post：每个角色固定音色，先采用并绑定实测声音，再专用对口型，不直接叠对白"),
        lines: z.array(z.object({
            speakerId: directionText, text: directionText,
            start: z.number().finite().nonnegative(), end: z.number().finite().positive(),
            delivery: directionText, lipSync: z.enum(["visible", "offscreen"]), framing: directionText,
            reactions: z.array(z.object({
                listenerId: directionText, cue: directionText.regex(/[\p{L}\p{N}]/u).describe("本句中触发可见反应的原词"),
                before: directionText.describe("听清该词前的可见动作或视线"), after: directionText.describe("听清后发生的可见变化"),
            }).strict()).max(8).optional(),
            audio: z.object({ mediaId: z.string().min(1), text: directionText }).strict().optional(),
            coverage: z.array(z.object({ start: z.number().finite().nonnegative(), end: z.number().finite().positive(), description: directionText }).strict()).min(1).max(40).optional(),
        }).strict()).max(40),
    }).strict(),
}).strict();

export const advertisingSchema = z.object({
    beatId: directionText, productRead: directionText, cutToNext: directionText, sound: directionText,
    pilotKey: z.string().trim().min(1).max(100).optional(),
}).strict();

const assetStateDelta = z.record(z.record(z.any()).nullable());
export const stateDeltaSchema = z.object({
    characters: assetStateDelta.optional(), wardrobe: assetStateDelta.optional(), props: assetStateDelta.optional(),
    environment: z.record(z.any()).optional(), lighting: z.record(z.any()).optional(),
    motion: z.record(z.any()).optional(), emotional: z.record(z.any()).optional(),
}).strict();

export const techniqueSelectionSchema = z.object({
    id: z.string().max(120).refine(id => !!findFilmTechnique(id), "未知镜头技法，请先 searchTechniques"),
    purpose: z.string().trim().min(1).max(1000), execution: z.string().trim().min(10).max(2000),
    start: z.number().finite().nonnegative().optional(), end: z.number().finite().positive().optional(),
}).strict();

export const shotInput = z.object({
    sequenceId: z.string(), sceneId: z.string().optional(), order: z.number().int().optional(),
    title: z.string().default(""),
    source: z.object({
        scriptHash: z.string().length(64).optional(),
        beatIndexes: z.array(z.number().int().nonnegative()).max(1000).default([]),
        beats: z.array(z.string().max(12000)).max(1000).default([]),
        revisionId: z.string().max(100).optional(), sceneId: z.string().regex(/^s\d{2,3}$/).optional(),
        episodeNumber: z.number().int().min(1).max(100).optional(),
        sceneText: z.string().max(12000).optional(), speech: z.string().max(6000).optional(), knowledge: z.string().max(2000).optional(),
    }).strict().optional(),
    continuityFromShotId: z.string().min(1).max(128).nullable().optional().describe("明确接续本项目更早序列或本序列更早镜头的末态；分集首镜显式指定，不按场景名推断倒叙或时间跳跃"),
    continuity: z.object({
        mode: z.enum(["opening", "continuous", "coverage", "parallel", "ellipsis", "montage"]),
        reason: directionText.describe("为什么在此切镜，观众从前镜的什么信息理解本镜；首镜写建立什么事件"),
        visual: directionText.describe("本镜起点如何承接动作阶段、视线、空间或视觉母题；换机位不复制前镜构图"),
        audio: directionText.describe("切点的对白、环境声、音乐如何连接；无声明确写无声，不新增对白"),
    }).strict().optional().describe("正式生成前由导演填写的跨镜关系；continuous/coverage须指定continuityFromShotId，parallel可指定本支线更早镜头，opening/ellipsis/montage不继承无关前镜状态"),
    narrativeFunction: z.enum(NARRATIVE_FUNCTIONS).default("Establish"),
    assetIds: z.array(z.string()).default([]),
    wardrobeByCharacter: z.record(z.string().min(1), z.string().min(1).nullable()).optional(),
    visibleAssetIds: z.array(z.string()).optional().describe("本镜实际出镜的资产，须为 assetIds 的子集；画外声音保留在对白中。省略时兼容旧镜头，沿用 assetIds；空数组表示无人无物出镜"),
    initiallyHiddenAssetIds: z.array(z.string().min(1)).optional().describe("本镜稍后才入画或揭示的出镜资产。首帧不发送其外观和专属参考，视频按本镜动作揭示"),
    action: z.string().default(""), performance: z.object({ emotion: z.string().default(""), intensity: z.number().default(0.5), eyeline: z.string().default(""), lookTarget: z.string().default(""), gesture: z.string().default(""), timing: z.string().default("") }).default({}),
    blocking: z.object({ foreground: z.string().default(""), midground: z.string().default(""), background: z.string().default("") }).default({}),
    camera: cameraSchema.default({}), lighting: lightingSchema.default({}),
    intendedStateDelta: stateDeltaSchema.default({}).describe("只记录镜尾变化，按 characters/wardrobe/props/environment/lighting/motion/emotional 分组；人物或持物变化为 {characters:{真实资产ID:{position:位置}},props:{真实资产ID:{heldBy:角色ID,present:true}}}，不把资产ID直接放在根层，不用字符串替代状态对象；null 删除该资产状态"),
    freedomMap: freedomMapSchema.optional(), constraints: z.array(z.string()).default([]),
    duration: z.number().finite().positive().max(3600).describe("本生成段计划用于剪辑的总时长，按完整剧情段落规划；必须显式提供，不默认4秒"),
    generationDuration: z.number().finite().positive().max(3600).optional(),
    durationReason: z.string().trim().min(3).max(500).optional().describe("采用短于当前模型/分辨率上限的生成时长时，记录用户指定短片、段落收尾或必要拆分/局部修复的具体依据"),
    musicVideo: musicVideoSchema.nullable().optional(),
    interactions: z.array(z.object({
        assetIds: z.array(z.string().min(1)).min(1).max(6),
        start: z.number().finite().nonnegative(), contactAt: z.number().finite().nonnegative(), end: z.number().finite().positive(),
        approach: directionText, contact: directionText, force: directionText, support: directionText,
        release: directionText, endState: directionText,
    }).strict()).max(12).optional().describe("关键接触动作的实际受力链；镜内秒数，持握未释放可明确仍由谁承托，不能为填字段编造动作"),
    creativeBrief: creativeBriefSchema.optional(),
    advertising: advertisingSchema.optional(),
    techniques: z.array(techniqueSelectionSchema).max(8).optional(),
    inspectionRegion: referenceCropSchema.nullable().optional(),
    subtitle: z.string().default(""),
    modelOverride: z.any().optional(),
    realism: z.object({
        surface: z.string().max(4000).default(""),
        imaging: z.string().max(4000).default(""),
        world: z.string().max(4000).default(""),
        motion: z.string().max(4000).default(""),
        cinematic: z.string().max(4000).default(""),
    }).default({}),
});
export type ShotInput = z.infer<typeof shotInput>;

export function validateActionTimeline(shot: Pick<ShotInput, "camera" | "musicVideo" | "duration" | "generationDuration">) {
    const design = shot.camera?.design;
    if (design?.timeline && shot.musicVideo) throw bad("动作时间线只能有一份；MV请使用musicVideo.timeline并移除camera.design.timeline，由助手合并节拍，不需用户重复确认");
    const timeline = design?.timeline ?? shot.musicVideo?.timeline;
    if (design?.mode && !timeline) throw bad("已指定连续或切镜模式，请先补齐动作时间线；不能以一行慢推或转头替代完整设计");
    if (!timeline) return;
    const parsed = actionTimelineSchema.safeParse(timeline);
    if (!parsed.success) throw bad("动作时间线无效", parsed.error.issues);
    const duration = shot.generationDuration ?? shot.duration;
    if (!Number.isFinite(duration) || duration < shot.duration || Math.abs(parsed.data.at(-1)!.end - duration) > 0.000001) throw bad("动作时间线须覆盖实际生成时长，生成时长不能短于计划使用时长；多余部分作为剪辑余量，不拉慢核心动作");
    if (design?.mode === "singleTake" && parsed.data.some(item => item.transition === "cut")) throw bad("一镜到底不能包含镜内切镜；请改用连续走位和构图变化，或明确改为多镜方案");
}

export function validateMusicVideoTiming(shot: Pick<ShotInput, "musicVideo" | "duration" | "generationDuration">) {
    if (!shot.musicVideo) return;
    const parsed = musicVideoSchema.safeParse(shot.musicVideo);
    if (!parsed.success) throw bad("MV 编排参数无效", parsed.error.issues);
    const musicVideo = parsed.data;
    const duration = shot.generationDuration ?? shot.duration;
    if (!Number.isFinite(duration) || duration < shot.duration || Math.abs(musicVideo.timeline.at(-1)!.end - duration) > 0.000001) {
        throw bad("MV 时间轴须完整覆盖生成时长，生成时长不能短于计划使用时长");
    }
}
