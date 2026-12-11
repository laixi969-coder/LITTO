import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { isAdvertisingKind, isShortDrama, musicFilmWritingGuide, shortDramaTopicGuide, usesShortDramaTopics } from "@toonflow/tool-scene-list/storyProject";
import { createSkillContext, loadAgentSkills, readAdvertisingInstructions, readCharacterCraft, readStoryInstructions, readStoryMethod, readViralCore } from "@/agent/skills";
import { readStoryProject } from "@/utils/story";
import { cloud } from "@/lib/cloud";
import { currentTenant } from "@/utils/tenant";
import { workspaceProject } from "@/utils/media/jobs";
import { isKlingOmniModel, isSeedance2Model, selectedModel } from "@/utils/modelSelection";
import { getMediaProvider } from "@/utils/media/provider";

type SkillTools = Pick<ToolDefinition, "name" | "parameters">[];

function canReadSkills(tools: SkillTools) {
  const operator = tools.find(tool => tool.name === "skillOperator");
  const actions = (operator?.parameters as { properties?: { action?: { enum?: unknown[] } } } | undefined)?.properties?.action?.enum;
  return operator ? !!actions?.includes("read") : tools.some(tool => tool.name === "read");
}

function explicitlyNamesSkill(task: string, name: string) {
  return task.split(/[^a-zA-Z0-9_-]+/).includes(name);
}

export async function loadStoryWritingContext(cwd: string, tools: SkillTools, task: string, signal?: AbortSignal, musicFilm = false) {
  if (!canReadSkills(tools)) return "";
  const project = await readStoryProject(cwd);
  const skillName = project.brief.kind === "shortDramaCommerce" ? "workflow" : isAdvertisingKind(project.brief.kind) ? "adfilm" : "story";
  const skill = loadAgentSkills(cwd).skills.find(item => item.name === skillName);
  if (!skill || skill.disableModelInvocation && !explicitlyNamesSkill(task.split("\n", 1)[0] ?? "", skill.name)) return "";
  const method = await readStoryInstructions(cwd, signal, task, project);
  return [method, musicFilm ? musicFilmWritingGuide : "", "写可拍的场次时，交代已有光源让观众看清什么，以及人物何时察觉、确认并行动；无人物段落跟随产品或环境变化，歌舞沿原曲乐句。纯文字阶段保留剧本文体，具体灯位与表演节拍留给分镜。"].filter(Boolean).join("\n\n");
}

async function selectedVideoSkillModel() {
  const model = selectedModel("video");
  if (!model) return undefined;
  if (!/^ep[-_]/i.test(model.modelId)) return { ...model, seedance: isSeedance2Model(model.modelId), klingOmni: isKlingOmniModel(model.modelId) };
  // ACT: 火山接入点隐藏型号，只用当前供应商中同一 ID 的已配置名称判断；不能从任务或其他连接猜测。
  try {
    const provider = await getMediaProvider(model.providerId);
    const configured = provider.models.find(item => item.type === "video" && item.id === model.modelId);
    const label = configured?.label ?? "";
    return { ...model, seedance: isSeedance2Model(label), klingOmni: isKlingOmniModel(label) };
  } catch {
    return { ...model, seedance: false, klingOmni: false };
  }
}

export async function loadModelSkillContext(cwd: string, tools: SkillTools, task = "") {
  const model = await selectedVideoSkillModel();
  if (!model) return "当前尚未选定视频模型，不启用任何模型专项格式；不能把技能默认值当作模型选择。";
  const status = `当前视频模型：${model.providerId} / ${model.modelId}。以此选择替代本轮旧模型快照；其他模型的专项格式与能力假设停止适用，保留创作规格并按当前真实模式重新编译。`;
  const specialty = model.seedance
    ? { label: "Seedance", path: "references/seedanceDirector.md" }
    : model.klingOmni
      ? { label: "可灵 O3 Omni", path: "references/klingOmniDirector.md" }
      : undefined;
  if (!specialty) return `${status}\n当前未匹配到型号专项，使用通用摄影、动作与连续性方法，能力以 listMediaModels 和实际节点回读为准，不借用 Seedance/可灵 O3 Omni/Higgsfield 等其他模式的参数。接入点型号不明时先核对配置，不能假称已加载。`;
  if (!canReadSkills(tools)) return `${status}\n技能正文读取未开启，未加载 ${specialty.label} 专项规则，不能声称已使用。`;
  const skill = loadAgentSkills(cwd).skills.find(item => item.name === "workflow");
  if (!skill || skill.disableModelInvocation && !explicitlyNamesSkill(task, skill.name)) return `${status}\nworkflow 缺失或已关闭自动调用，未加载 ${specialty.label} 专项规则。`;
  try {
    const context = createSkillContext(cwd);
    const documents = await Promise.all([undefined, specialty.path].map(path => context.read({ name: "workflow", path })));
    return [status, ...documents.map(document => `### ${document.name} / ${document.scope} / ${document.path}\n${document.content}`)].join("\n\n");
  } catch (error) {
    return `${status}\n${specialty.label} 专项规则读取失败：${error instanceof Error ? error.message : String(error)}。模型选择已保存，不因技能缺项重复选择或假称已加载。`;
  }
}

export async function loadProductionSkillContext(cwd: string, tools: SkillTools, task: string) {
  const available = loadAgentSkills(cwd).skills;
  const explicitNames = available.filter(skill => explicitlyNamesSkill(task, skill.name)).map(skill => skill.name);
  const project = await readStoryProject(cwd);
  const topicGuide = usesShortDramaTopics(project, task) ? shortDramaTopicGuide : "";
  if (!explicitNames.length && !tools.some(tool => ["readStoryProject", "updateStoryProject", "readSceneList", "saveSceneList", "saveBreakdown", "productionSpec", "generateImage", "generateVideo", "generateAudio", "generateShots", "nodeTools", "getCanvas"].includes(tool.name))) return topicGuide;
  const shortDrama = isShortDrama(project.brief);
  const commercialProject = isAdvertisingKind(project.brief.kind);
  const advertising = commercialProject || /adfilm|brandFilm|商业广告|广告|品牌片|产品片|带货|\bugc\b|探店|餐厅推广/i.test(task);
  const story = /剧情|剧本|故事|短剧|漫剧|中剧|电影|story/i.test(task) || !!topicGuide && /集|大纲|框架|写|创作|继续|接着/.test(task);
  const videoSound = /配音|旁白|画外音|配乐|背景音乐|分轨|\bbgm\b|seed\s*audio\s*1\.5|seed\s*tts\s*[23](?:\.0)?|豆包语音|念稿腔|播音腔|解说腔|声线|气口|voice[ -]?over|dubbing|background music/i.test(task);
  const music = /\bmv\b|musicFilm|音乐视频|音乐短片|音乐电影/i.test(task) || !advertising && !story && /歌曲|演唱|唱跳/.test(task);
  const topics = [
    { match: /人物|角色|表演|表情|微表情|情绪戏|哭戏|面瘫|假笑|蜡像|情绪转折|视线轨迹|眼神戏|活人感|对白|对话|口播|演唱|唱跳|反应|演技|vlog|自拍|performance|dialogue|facial|micro.?expression/i, name: "cinema", paths: ["references/performanceDirection.md", "references/creativePreparation.md", "references/humanPerformance.md"] },
    { match: /emotionDirector|情绪戏|微表情|哭戏|面瘫|假笑|蜡像|念稿腔|播音腔|解说腔|口播|即梦|可灵|kling|jimeng/i, name: "emotionDirector", paths: [] },
    { match: /资产|角色卡|三视图|四视图|妆造|服装|道具|场景设计/, name: "workflow", paths: ["references/assets.md", "references/methods/visualDesign.md"] },
    { match: /妆造|服装|换装|妆发|衣装/, name: "workflow", paths: ["references/methods/characterStyling.md"] },
    { match: /布光|灯光|光线|调色|滤镜|色板|材质|质感|视频|镜头|关键帧|生图|vlog|自拍|明亮|lighting|grading|filter/i, name: "workflow", paths: ["references/methods/colorAndLight.md"] },
    { match: /真人|写实|逼真|拟真|照片级|质感|皮肤|塑料|蜡像|手机|视频|镜头|关键帧|生图|realism|photoreal|live.action/i, name: "continuity", paths: ["references/realism.md"] },
    { match: /创意|大纲|编剧|写.*剧本|故事开发/, name: "story", paths: [] },
    { match: /镜头|分镜|运镜|摄影|构图|机位|俯视|剖面|全景|白模|camera|cinematography/i, name: "cinema", paths: ["references/shotLanguage.md", "references/masterShots.md"] },
    { match: /机位|构图|运镜|9:16|竖屏|竖版|压迫感|孤独感|悬念感|失控感|情绪镜头|情绪处方|提示词太平|改机位|反推机位|拉片/i, name: "cinema", paths: ["references/emotionCamera.md"] },
    { match: /场面调度|对话调度|对白调度|正反打|过肩|轴线|三角机位|力量对比|走位|blocking|staging/i, name: "filmDirecting", paths: [] },
    { match: /九宫格|九格|9\s*[宫宮格]|十六宫格|16\s*[宫宮格]|多格分镜|宫格分镜|storyboard\s*grid/i, name: "cinema", paths: ["references/storyboardGrid.md"] },
    { match: /剖面|全景|白模|空间设计|群像设计|环境|场景|反拍|反打|反向视角|换机位|真人|写实|脏旧|做旧|破败|维护状态|reverse.angle|photoreal|live.action/i, name: "workflow", paths: ["references/methods/visualDesign.md"] },
    { match: /打斗|交锋|群战|武打|武术|武侠|仙侠|拳脚|拳击|近战|对打|招式|剑术|搏击|格斗|追逐|武器|兵器|刀剑|剑斗|法术|combat|martial|fight|wuxia/i, name: "cinema", paths: ["references/combatDesign.md", "references/actionChoreography.md", "references/manjuActionDirection.md", "references/creativePreparation.md"] },
    { match: /声音|音效|混音|配音|口型|剪辑|对白|对话|dialogue/i, name: "cinema", paths: ["references/coverage.md"] },
    { match: /分段|接戏|续接|连贯|连续|长镜头|continuity/i, name: "videoPromptDirector", paths: ["references/segmentPlanning.md", "references/wardrobeContinuity.md"] },
    { match: /修复|穿帮|失败|漂移|提示词太平|改机位|改运镜|为什么平/, name: "videoPromptDirector", paths: ["references/failureRepair.md"] },
  ];
  // ACT: 明确的任务类型优先；简短续作沿用已保存简报，不根据附件正文猜作品类型。
  const api = cloud(), tenant = currentTenant();
  const projectId = api && tenant ? workspaceProject(cwd, false) : undefined;
  const pendingShots = projectId ? api!.scoped(tenant!.workspaceId).list("shots", { projectId }).filter(shot => !shot.approvedTakeId) : [];
  // ACT: 专项路由也读取待制作镜头，续作不能只靠本轮措辞；这里只匹配主题，不把全项目规格重复塞入上下文。
  const topicText = `${task}\n${JSON.stringify(project.revisions.find(item => item.id === project.approvedId)?.brief ?? project.brief)}\n${JSON.stringify(pendingShots.map(shot => ({ action: shot.action, creativeBrief: shot.creativeBrief, camera: shot.camera, lighting: shot.lighting, realism: shot.realism })))}`;
  const selectedTopics = topics.filter(topic => topic.match.test(topicText));
  const specialties = [
    { name: "cinema", path: "references/sceneDirection.md", match: /关键戏|备选拍法|另一种拍法|比较拍法/ },
    { name: "workflow", path: "references/sourceAndScript.md", match: /漫画(?:原[作页图]|改编|页|分格)|改编.{0,8}漫画|原作[页格]|漫改|条漫|manga|comic panels?/i },
    { name: "videoPromptDirector", path: "references/failureRepair.md", match: /局部返修|单镜返修|抢反应|反应.{0,3}(?:提前|早了)|抢拍|张错嘴|串嘴|首帧.{0,8}多[了出人]|(?:灯光|光向|光线).{0,3}跳|曝光抽动/ },
    { name: "videoPromptDirector", path: "references/segmentPlanning.md", match: /剪点|剪接点|接点重复|跨段(?:接戏|重复)|动作重演/ },
    { name: "cinema", path: "references/stillParallax.md", match: /视差|静图纵深|深度图|parallax|2\.5d/i },
    { name: "cinema", path: "references/screenCombat.md", match: /打斗|打戏|武戏|武打|对打|斗法|对决|交锋|格斗|动作戏|武侠动作|fight scene|screen combat/i },
    { name: "workflow", path: "references/methods/characterForgeLibtv.md", match: /选角|试镜|定妆|(?:角色|演员|人物)人选|(?:给我|推荐|比较).{0,8}人选|角色母版|角色锻造|人物母版|表情板|角色板|(?:生成|设计|创建|预设|新建|创作|塑造).{0,12}(?:角色|演员|人物)|(?:人物|角色).{0,8}(?:创作|三视图|四视图|设计|资产)|全身母版|换母版|character[- ]forge|casting sheet/i },
  ].filter(method => method.match.test(topicText)).map(({ name, path }) => ({ name, path }));
  const sequenceKinds = new Set(projectId ? api!.scoped(tenant!.workspaceId).list("sequences", { projectId }).map(item => item.kind).filter(Boolean) : []);
  const savedKind = project.version > 0 ? project.brief.kind : sequenceKinds.size === 1 ? [...sequenceKinds][0] : project.brief.kind;
  const cgAnimation = savedKind === "cgAnimation";
  // ACT: 先读取已保存的制作上下文再判断入口，避免“再快一点”等续作指令在专项路由前被漏掉。
  if (!explicitNames.length && !videoSound && !music && !advertising && !story && !shortDrama && !cgAnimation && !selectedTopics.length && !specialties.length && !/视频|短片|漫剧|影调|改光|分镜|场景|生成|制作|继续|接着|这部作品|旅拍|婚礼|旅行|vlog|小清新|自然光|清透色彩|中式园林|月洞门|游廊|东方奇境|巨物花木|云上天宫|东方梦境|提示词|videoPromptDirector|emotionDirector|情绪戏|微表情|哭戏|面瘫|假笑|蜡像|口播|即梦|可灵/i.test(topicText)) return topicGuide;
  if (!canReadSkills(tools)) {
    return [topicGuide, "## 制作技能状态\n本轮技能正文读取未开启，未自动加载制作技能；不能声称已使用。"].filter(Boolean).join("\n\n");
  }
  const shortDramaCommerce = savedKind === "shortDramaCommerce";
  // ACT: MV 内讨论剧情或说“不要故事”仍是 MV；明确指定 story 技能才切回故事入口。
  const kind = cgAnimation || shortDramaCommerce || shortDrama || isAdvertisingKind(savedKind) ? savedKind : music ? "musicFilm" : advertising ? "adfilm" : story && (savedKind !== "musicFilm" || explicitNames.includes("story")) ? "story"
    : savedKind;
  const primary = shortDramaCommerce ? "workflow" : kind === "musicFilm" ? "musicfilm" : ["adfilm", "brandFilm"].includes(kind) ? "adfilm" : "story";
  const intentText = explicitNames.length || /图片|图像|生图|视频|短片|分镜|剧本|五板块/.test(task) ? task : topicText;
  const imagePrompt = explicitNames.includes("gavenDirectImagePrompts") || /(?:图片|图像|生图|文生图).*提示词|提示词.*(?:图片|图像|生图)/.test(intentText) && !/视频|短片|分镜/.test(intentText);
  const scriptPrompt = explicitNames.includes("gavenScriptToVideo") || /(?:剧本|分镜).*(?:转|改写成|整理成).*(?:视频)?提示词/.test(intentText);
  const standalonePrompt = explicitNames.includes("videoPromptDirector") || /五板块|视频提示词|视频节点|生成段/.test(intentText);
  // ACT: 仅对明确的文字创作收窄上下文；按分句排除否定要求，复杂或不明意图仍沿用制作流程。
  const taskIntent = task.split(/[，,。；;\n]/).filter(part => !/^(?:请)?(?:不要|不用|无需|不必|不|勿)/.test(part.trim())).join("\n");
  const cgVisualTask = cgAnimation && /出图|系列图|角色系列|景别|定稿图|分段版|生图提示词|电影质感|角色锚点|银黑|midjourney|seedance/i.test(taskIntent);
  const storyOnly = !cgVisualTask && (story || shortDramaCommerce) && (commercialProject || ["story", "workflow"].includes(primary)) && !pendingShots.length && !imagePrompt && !scriptPrompt && !standalonePrompt
    && !/视频|分镜|镜头|关键帧|运镜|拍摄|预演|成片|制片|拆解|场次表|资产|定妆|三视图|出图|生图|剪辑/.test(taskIntent);
  // ACT: 采用稿已存在且本轮只拆分镜时，不重复加载编剧、资产生产与生成协议；不明确的续作仍走原流程。
  const storyboardOnly = !!project.approvedId && !explicitNames.length && /分镜/.test(taskIntent)
    && !imagePrompt && !scriptPrompt && !standalonePrompt
    && !/改写|重写|续写|完善故事|创作剧本|创作故事|大纲|生成|出图|制作|成片|资产|角色卡|三视图/.test(taskIntent);
  // ACT: 文字/单图专项只加载自己的方法；正式制作不预读互斥的五板块输出协议。
  const focusedNames = explicitNames.filter(name => ["videoSound", "emotionDirector", "gavenDirectImagePrompts", "gavenScriptToVideo", "gavenQingluAllegory", "insight", "directorPalettes", "breakdown", "canvas"].includes(name));
  const names = focusedNames.length ? [...focusedNames] : imagePrompt ? ["gavenDirectImagePrompts"] : scriptPrompt ? ["gavenScriptToVideo"]
    : storyOnly ? [primary] : storyboardOnly ? ["cinema", "continuity"] : ["workflow", primary, "cinema", "continuity", ...(standalonePrompt ? ["videoPromptDirector"] : [])];
  if (videoSound && !names.includes("videoSound")) names.unshift("videoSound");
  if (commercialProject) {
    if (!names.includes("adfilm")) names.push("adfilm");
    if (/拆解|拆剧本|拆(?:分成|成|分)?资产|资产清单/.test(taskIntent) && !names.includes("breakdown")) names.push("breakdown");
  }
  if (primary === "musicfilm" && names.includes("musicfilm")) names.push("story");
  if (!storyOnly && !storyboardOnly && !imagePrompt && !scriptPrompt && !focusedNames.length) {
    if (/旅拍|婚礼|旅行|vlog/i.test(topicText)) names.push("travelWeddingDirector");
    if (/小清新|清透色彩|光感清新|lightFreshDirector/.test(topicText)) names.push("lightFreshDirector");
    if (/中式园林|月洞门|游廊/.test(topicText)) names.push("chineseGardenDirector");
    if (/东方奇境|巨物花木|云上天宫|东方梦境/.test(topicText)) names.push("orientalEpicDirector");
  }
  const focused = storyOnly || storyboardOnly || focusedNames.length || imagePrompt || scriptPrompt;
  // 所有制作入口共用一份分场方法，专项入口只补这份短文，保留原有输出协议。
  if (!focusedNames.length || focusedNames.some(name => ["breakdown", "gavenScriptToVideo", "gavenDirectImagePrompts"].includes(name))) {
    specialties.push({ name: "cinema", path: "references/sceneDirection.md" });
  }
  if (!focused) {
    for (const topic of selectedTopics) if (!names.includes(topic.name)) names.push(topic.name);
  }
  for (const name of explicitNames) if (!names.includes(name)) names.push(name);
  // ACT: 短剧带货只复用公共制作工艺，不并入其他板块的创意主方法。
  if (shortDramaCommerce) {
    for (let index = names.length - 1; index >= 0; index--) if (["story", "adfilm", "musicfilm"].includes(names[index]!)) names.splice(index, 1);
    if (!names.includes("workflow")) names.push("workflow");
  }
  if (cgAnimation && !storyOnly) specialties.push(
    { name: "cinema", path: "references/cinematicCg.md" },
    { name: "cinema", path: "references/cinematicCgPrompts.md" },
  );
  const videoModel = names.includes("workflow") || names.includes("gavenScriptToVideo") || names.includes("emotionDirector") ? await selectedVideoSkillModel() : undefined;
  if (names.includes("gavenScriptToVideo") && (videoModel?.seedance || videoModel?.klingOmni) && !names.includes("workflow")) names.push("workflow");
  const context = createSkillContext(cwd);
  const documents: string[] = topicGuide ? [topicGuide] : [];
  const warnings: string[] = [];
  // ACT: 镜头语言是制作基础；其他专项按任务、简报和待制作镜头预读，避免全量知识挤占上下文。
  const emotionReferences = [
    ...((/即梦|jimeng|seedance/i.test(topicText) || videoModel?.seedance) ? ["references/jimengTemplate.md"] : []),
    ...((/可灵|kling|\bo3\b|omni/i.test(topicText) || videoModel?.klingOmni) ? ["references/klingOmniTemplate.md"] : []),
    ...(videoSound || /配音|音色|念稿腔|播音腔|解说腔|声线|气口|eleven/i.test(topicText) ? ["references/voiceActingTemplates.md"] : []),
    ...(/口播|干货|对照|翻车|主理人/i.test(topicText) ? ["references/hostShortVideoWorkflow.md"] : []),
  ];
  const referencePaths: Record<string, string[]> = {
    videoPromptDirector: ["references/segmentPlanning.md", ...(standalonePrompt ? ["references/fiveBlockWriting.md"] : [])],
    cinema: ["references/shotLanguage.md", "references/movementDirection.md", "references/referenceQuality.md"],
    workflow: [],
    adfilm: ["references/creativeTranslation.md"],
    musicfilm: ["references/musicVideoDirection.md"],
    continuity: ["references/shotChecklist.md"],
    travelWeddingDirector: ["references/cameraActionMethods.md"],
    lightFreshDirector: ["references/lightAndColor.md"],
    chineseGardenDirector: ["references/spaceAndLight.md"],
    orientalEpicDirector: ["references/scaleAndStructure.md", "references/dreamSpace.md"],
    gavenScriptToVideo: ["references/camera-motion.md", "references/performance.md", "references/continuity-qc.md"],
    emotionDirector: emotionReferences,
    filmDirecting: [],
  };
  if (shortDramaCommerce) referencePaths.workflow.push("references/shortDramaCommerce.md", "references/methods/shortDramaStory.md");
  if (project.brief.productImages?.length && ["shortDramaCommerce", "adfilm", "brandFilm"].includes(savedKind)) {
    if (!names.includes("workflow")) names.push("workflow");
    referencePaths.workflow.push("references/methods/productReference.md");
  }
  if (storyboardOnly) referencePaths.cinema = ["references/shotLanguage.md", "references/movementDirection.md", "references/performanceDirection.md", "references/coverage.md"];
  // ACT: 默认视频模型在开始本轮前已选定时预读模型规则；中途切换仍须按工具返回的实际模型读取。
  if (names.includes("workflow") && videoModel?.seedance) referencePaths.workflow.push("references/seedanceDirector.md");
  if (names.includes("workflow") && videoModel?.klingOmni) referencePaths.workflow.push("references/klingOmniDirector.md");
  // 仅拆分镜仍需当前场面的动作、表演与真实感方法；不重新加载故事开发或资产生产。
  if (!focused || storyboardOnly) for (const topic of selectedTopics) {
    if (topic.name !== "story" && (!focused || names.includes(topic.name))) referencePaths[topic.name].push(...topic.paths);
  }
  for (const name of new Set([...names, ...specialties.map(method => method.name)])) {
    const skill = available.find(item => item.name === name);
    if (!skill) { warnings.push(`缺少技能 ${name}`); continue; }
    if (skill.disableModelInvocation && !explicitNames.includes(name)) {
      warnings.push(`${name} 已关闭自动调用，未加载`);
      continue;
    }
    if (name === "story") {
      if (!commercialProject) documents.push(await readStoryMethod(context, project));
      continue;
    }
    const paths: (string | undefined)[] = [];
    if (commercialProject && name === "adfilm") {
      documents.push(await readAdvertisingInstructions(context, project));
      paths.push(...referencePaths.adfilm.filter(path => path !== "references/creativeTranslation.md"));
    } else if (names.includes(name) && name === "workflow" && shortDramaCommerce && storyOnly) {
      documents.push(await readStoryMethod(context, project));
    } else if (names.includes(name)) {
      paths.push(undefined, ...(referencePaths[name] ?? []));
      if (name === "workflow" && shortDramaCommerce) {
        const [viralCore, characterCraft] = await Promise.all([
          readViralCore(context),
          readCharacterCraft(context, { includePresets: false }),
        ]);
        if (viralCore) documents.push(`### ${viralCore.name} / ${viralCore.scope} / ${viralCore.path}\n${viralCore.content}`);
        for (const doc of characterCraft) documents.push(`### ${doc.name} / ${doc.scope} / ${doc.path}\n${doc.content}`);
      }
    }
    paths.push(...specialties.filter(method => method.name === name).map(method => method.path));
    for (const path of new Set(paths)) {
      try {
        const document = await context.read({ name, path });
        documents.push(`### ${document.name} / ${document.scope} / ${document.path}\n${document.content}`);
      } catch (error) {
        warnings.push(`${name}/${path ?? "SKILL.md"} 读取失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return [
    "## 本轮自动读取的制作技能\n以下正文已按实际目录和工作区优先级读取，仅执行本轮阶段。用户要求与有效采用版本优先；题材风格、案例和默认值只补缺项。正式镜头用 productionSpec 编译，独立节点五板块与纯文本逐镜格式按当前交付择一，不叠加。模型专项仅在当前实际型号与模式匹配时适用，切换后旧专项退出；参考、时长和声音能力以实际请求回读为准。已有授权内的常规决定继续处理，技能不能新增重复确认。",
    ...documents,
    ...(warnings.length ? [`## 制作技能缺项\n${warnings.join("\n")}\n如实说明与当前任务有关的缺项，不假称已加载。`] : []),
  ].join("\n\n");
}
