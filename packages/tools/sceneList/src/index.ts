import { z } from "zod";
import type { ToolDefinition, ToolFiles, ToolPlugin } from "@toonflow/tools-scaffold/runtime";
import { breakdownSchema, sceneListSchema, validateBreakdown, validateSceneList, type SceneList } from "./schema";
import { storyDraftSchema, storySceneSchema, storyActionSchema, storyDecisionSchema, storyProjectSchema, storyStale, newStoryProject, isShortDrama, shortDramaTopicGuide, usesShortDramaTopics, applyStoryTextEdits, storyTextEditsSchema } from "./storyProject";
import { visualDirectors, visualFrames, resolveVisualBoard } from "./visualReference";
import { inspectStoryLogic, storyLogicSchema } from "./storyLogic";

const sceneListPath = "场次表.json";
const historyDirectory = "场次表历史";
const breakdownPath = "拆解清单.json";
const storyApprovalSchema = z.strictObject({ revisionId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/) });
const draftParameters = storyDraftSchema.extend({
  expectedVersion: z.number().int().nonnegative(),
  parentId: storyApprovalSchema.shape.revisionId.optional().describe("从已有版本发展新稿时传其 id，首稿省略"),
  scenes: z.array(storySceneSchema.extend({
    episodeNumber: storySceneSchema.shape.episodeNumber.nullish().transform(value => value ?? undefined),
  })).min(1).max(100).describe("每项为一个完整场次对象，同场的逐镜正文放在 text"),
  canon: storyDraftSchema.shape.canon.default([]),
  threads: storyDraftSchema.shape.threads.default([]),
});
const storyDecisionParameters = z.strictObject({ decision: storyDecisionSchema });
const castContext = z.object({ characters: z.array(z.object({
  id: z.string(), name: z.string(), libraryId: z.string().optional(), actorName: z.string().optional(), referenceMediaId: z.string().optional(),
  casting: z.object({ gender: z.string().optional(), ageGroup: z.string().optional() }).optional().catch(undefined),
})).optional() }).optional();
const storyTextSchema = z.strictObject({
  text: z.string().min(1).max(120000).describe("待交付的正文原文；统计篇幅时不含标题或说明，精确改稿时传完整原稿"),
  edits: storyTextEditsSchema.optional(),
  minCharacters: z.number().int().positive().max(120000).optional(),
  maxCharacters: z.number().int().positive().max(120000).optional(),
  countMode: z.enum(["text", "characters"]).optional().describe("默认text：统计字母、汉字和数字，不计空白及标点；仅明确要求含标点的字符数时用characters"),
  logic: storyLogicSchema.optional(),
  requireRuleValidation: z.boolean().optional().describe("需要核对异常规则关键使用时为true；高概念题材本身不代表存在超自然规则"),
}).refine(value => !value.minCharacters || !value.maxCharacters || value.minCharacters <= value.maxCharacters, "字数下限不能大于上限");

type SavedSceneList = SceneList & { schemaVersion: 1; version: number; savedAt: string };

async function readSaved(files: ToolFiles): Promise<SavedSceneList | null> {
  const raw = await files.readFile(sceneListPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  return raw ? JSON.parse(raw.toString("utf8")) as SavedSceneList : null;
}

function rejected(issues: string[]): never {
  throw new Error(`未保存，请修正后重新调用：\n- ${issues.join("\n- ")}`);
}

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], details: value });

const plugin: ToolPlugin = {
  validateConfig: config => z.strictObject({}).parse(config),
  createTools({ files, story }) {
    // 省略版本号时只绑定本轮工具已读过的采用稿，避免并发换稿后把旧场次挂到新稿。
    let readRevisionId: string | undefined;
    async function checkStory(value: SceneList) {
      if (!story) return;
      const project = storyProjectSchema.extend({ productionContext: castContext }).parse(await story.read());
      const cast = project.productionContext?.characters?.filter(actor => actor.libraryId) ?? [];
      // 版本用于并发控制；仅收藏视觉参考不代表已经进入故事采用流程。
      if (!project.revisions.length && !project.sources.length && !project.directions.length && JSON.stringify(project.brief) === JSON.stringify(newStoryProject().brief)) {
        return { approved: undefined, cast, visualReferences: resolveVisualBoard(project.visualBoard) };
      }
      await story.validateSources?.();
      const approved = project.revisions.find(item => item.id === project.approvedId);
      if (!approved || storyStale(project, approved)) rejected(["请先确认采用当前有效剧本"]);
      if (value.storyRevisionId !== approved.id) rejected(["场次表所据版本与当前采用稿不一致，请读取 readStoryProject，按当前采用稿整理场次"]);
      if (JSON.stringify(value.scenes.map(item => item.sceneId)) !== JSON.stringify(approved.scenes.map(item => item.sceneId))) rejected(["场次表须按已采用剧本的顺序保留全部 sceneId"]);
      if ((isShortDrama(project.brief) || project.brief.kind === "cgAnimation") && value.kind !== "story") rejected(["短剧和 CG 动画沿用剧情片场次表，kind 须为 story"]);
      if (project.brief.kind === "shortDramaCommerce" && value.kind !== "shortDramaCommerce") rejected(["短剧带货的场次表 kind 必须为 shortDramaCommerce"]);
      if (project.brief.kind === "musicFilm") {
        if (value.kind !== "musicFilm") rejected(["MV 的场次表 kind 必须为 musicFilm"]);
        for (const [index, scene] of value.scenes.entries()) {
          const source = approved.scenes[index]!;
          for (const key of ["musicRange", "syncMode", "lyricLines"] as const) {
            if (source[key] !== undefined && JSON.stringify(scene[key]) !== JSON.stringify(source[key])) rejected([`场次 ${scene.sceneId} 的 ${key} 须沿用已采用剧本；调整音乐编排请先更新故事版本`]);
          }
        }
      }
      return { approved, cast, visualReferences: resolveVisualBoard(project.visualBoard) };
    }
    const tools: ToolDefinition[] = [
      {
        name: "prepareStoryText", label: "核对文字稿",
        description: "不写文件。核对不含标题的正文篇幅、数量声明与关键规则。默认按汉字、字母和数字计数，不计空白、标点及符号；明确要求含标点字符数时用countMode=characters。异常规则需要核对时用requireRuleValidation:true并提供logic.rules，引用关键行动及结果。边界变化和高潮应用只在实际涉及时记录，不强制为每个对象补实验或高潮。数量有歧义时先读取返回的quantities，再按claimId给logic.quantities的实际字串或全文未展示的依据。ready:false须修稿或补真实证据，不能把猜测填pass。精确局改传原稿和edits，其他文字由程序保留。核对后直接交付返回text，不重新生成；工具不代替语义审读或文学评价。",
        parameters: z.toJSONSchema(storyTextSchema, { io: "input", target: "draft-07" }),
        async execute(_id, params) {
          const input = storyTextSchema.parse(params);
          const text = applyStoryTextEdits(input.text, input.edits ?? []);
          const characters = [...text.replace(/\s/g, "")].length;
          const textCharacters = (text.match(/[\p{Letter}\p{Number}]/gu) ?? []).length;
          const countMode = input.countMode ?? "text";
          const logic = inspectStoryLogic(text, input.logic, input.requireRuleValidation);
          const count = countMode === "characters" ? characters : textCharacters;
          const withinRange = count >= (input.minCharacters ?? 0) && count <= (input.maxCharacters ?? Infinity);
          return json({ text, characters, textCharacters, countMode, count, minCharacters: input.minCharacters, maxCharacters: input.maxCharacters, hanCharacters: (text.match(/\p{Script=Han}/gu) ?? []).length,
            withinRange, logic, ready: withinRange && logic.ready });
        },
      },
      {
        name: "readVisualReferences", label: "读取视觉参考",
        description: "读取精选电影视觉参考库或某导演的画面来源。画像用于构图、光线与色彩探索；文字检索不代表已看图，参考片剧情不能成为当前故事事实。收藏通过 updateStoryProject 的 visualBoard 保存 frameId、purpose 和具体采用方法。",
        parameters: z.toJSONSchema(z.strictObject({ directorId: z.enum(visualDirectors.map(item => item.id)).optional() }), { io: "input", target: "draft-07" }),
        async execute(_id, params) {
          const input = z.strictObject({ directorId: z.enum(visualDirectors.map(item => item.id)).optional() }).parse(params);
          return json({ directors: input.directorId ? visualDirectors.filter(item => item.id === input.directorId) : visualDirectors,
            frames: input.directorId ? visualFrames.filter(item => item.director === input.directorId) : undefined,
            note: "电影图片为外部来源，收藏不等于生成素材授权。" });
        },
      },
      {
        name: "saveSceneList",
        label: "保存场次表",
        executionMode: "sequential",
        description: "保存剧本的结构化场次表。有故事项目时只依据 approvedId 对应的已采用正文、canon 和 threads，不从旧候选或旧审稿补回已删除的剧情、道具状态和光源。按正文可见动作区分道具递出、被接住和最终带走，人物与持物状态以该场实际结果为准。人物、场景、道具、服装的固定 id 用小写字母开头，只含小写字母和数字，例如 c1、loc1、prop1。CG 动画与分集短剧沿用 kind=story，逐场传已采用的 sceneId；短剧集号由 readSceneList 在 scenes[].story.episodeNumber 返回。服务端校验引用、顺序和体量，保存为新版本，旧版本移入历史。",
        parameters: z.toJSONSchema(sceneListSchema, { io: "input", target: "draft-07" }),
        async execute(_id, params, signal) {
          signal?.throwIfAborted();
          const { value, issues } = validateSceneList(params);
          if (!value) rejected(issues);
          value.storyRevisionId ??= readRevisionId;
          await checkStory(value);
          const previous = await readSaved(files);
          if (previous) {
            await files.mkdir(historyDirectory, true);
            await files.writeFile(`${historyDirectory}/v${previous.version}.json`, JSON.stringify(previous, null, 2));
          }
          const saved: SavedSceneList = { schemaVersion: 1, version: (previous?.version ?? 0) + 1, savedAt: new Date().toISOString(), ...value };
          await files.writeFile(sceneListPath, JSON.stringify(saved, null, 2));
          return json({ saved: sceneListPath, version: saved.version, scenes: saved.scenes.length, characters: saved.characters.length, locations: saved.locations.length,
            note: previous ? `旧版本已移到 ${historyDirectory}/v${previous.version}.json；已有拆解清单需按新版本重新拆解` : undefined });
        },
      },
      {
        name: "readSceneList",
        label: "读取场次表",
        description: "读取场次表及 version，并附已采用版本的 storyContext 与逐场 story 正文、目标、阻碍、变化、因果和音乐段落，供拆解和分镜使用。附加故事字段只读，不传回 saveSceneList；needsUpdate 时先更新场次表。",
        parameters: z.toJSONSchema(z.object({}), { io: "input", target: "draft-07" }),
        async execute() {
          const saved = await readSaved(files);
          if (saved) {
            try {
              const context = await checkStory(saved);
              if (context?.approved) return json({
                ...saved,
                storyContext: { revisionId: context.approved.id, brief: context.approved.brief, cast: context.cast, title: context.approved.title, outline: context.approved.outline, canon: context.approved.canon, threads: context.approved.threads, visualReferences: context.visualReferences },
                // ACT: 从采用版本即时关联正文，不在场次表再存一份可能过期的故事。
                scenes: saved.scenes.map((scene, index) => ({ ...scene, story: context.approved.scenes[index] })),
              });
              return json({ ...saved, cast: context?.cast, visualReferences: context?.visualReferences });
            }
            catch (cause) { return json({ ...saved, needsUpdate: true, reason: cause instanceof Error ? cause.message : "故事版本已改变" }); }
          }
          return json(saved ?? { saved: false, message: "还没有场次表，请先用 saveSceneList 保存" });
        },
      },
      {
        name: "saveBreakdown",
        label: "保存拆解清单",
        executionMode: "sequential",
        description: "按 readSceneList 的最新场次表、storyContext 及逐场 story 正文保存拆解清单，不从旧故事候选补回已删除的内容；造型等待制作设计明确为提案，不能冒充剧本事实。每项资产用 entityId 引用场次表实体，出场场次自动从场次表推导；场次表里的每个实体都必须拆成资产或在 skipped 写明理由。",
        parameters: z.toJSONSchema(breakdownSchema, { io: "input", target: "draft-07" }),
        async execute(_id, params, signal) {
          signal?.throwIfAborted();
          const sceneList = await readSaved(files);
          if (!sceneList) rejected(["还没有场次表，请先用 saveSceneList 保存场次表"]);
          const context = await checkStory(sceneList);
          const { value, issues } = validateBreakdown(params, sceneList);
          if (!value) rejected(issues);
          const assets = value.assets.map(item => {
            const name = sceneList.characters.find(character => character.id === item.entityId)?.name;
            const matches = item.type === "Character" ? context?.cast.filter(actor => item.assetId ? actor.id === item.assetId : actor.name === name) ?? [] : [];
            if (item.assetId && !matches.length) rejected([`「${item.name}」的 assetId 未匹配本项目已选演员，请核对 readSceneList 的选角资料`]);
            if (matches.length > 1) rejected([`「${name}」对应多个已选演员，请用 assetId 指定`]);
            const actor = matches[0];
            return actor ? { ...item, assetId: actor.id, libraryId: actor.libraryId, referenceMediaId: actor.referenceMediaId } : item;
          });
          await files.writeFile(breakdownPath, JSON.stringify({ schemaVersion: 1, savedAt: new Date().toISOString(), ...value, assets }, null, 2));
          return json({ saved: breakdownPath, sceneListVersion: value.sceneListVersion, assets: value.assets.length, skipped: value.skipped.length, gaps: value.gaps });
        },
      },
    ];
    if (story) tools.push({
      name: "readStoryProject", label: "读取故事工作台", description: "恢复创作简报、适用的短剧与漫剧选题规则、资料理解、方向、故事版本、已采用版本的事实/线索、审稿与预演、真实发布反馈。继续创作前先读。", parameters: z.toJSONSchema(z.object({})),
      async execute() {
        const project = storyProjectSchema.extend({ productionContext: z.unknown().optional() }).parse(await story.read());
        readRevisionId = project.approvedId;
        return json({ ...project, ...(usesShortDramaTopics(project) ? { topicGuide: shortDramaTopicGuide } : {}), visualReferences: resolveVisualBoard(project.visualBoard) });
      },
    }, {
      name: "saveStoryDraft", label: "保存剧本候选", executionMode: "sequential",
      description: "保存完整剧本候选。直接传 expectedVersion、title、outline、scenes；没有锁定事实或线索时省略 canon、threads。每次只存一版，返回的新版本可用 requestStoryApproval 采用。",
      parameters: z.toJSONSchema(draftParameters, { target: "draft-07", io: "input" }),
      async execute(_id, params) {
        const { expectedVersion, parentId, ...value } = draftParameters.parse(params);
        return json(await story.apply(expectedVersion, { type: "draft", parentId, value }));
      },
    }, {
      name: "updateStoryProject", label: "更新故事候选", executionMode: "sequential",
      description: "按 readStoryProject 的 version 保存资料、方向与审稿；写完整剧本使用 saveStoryDraft。审稿按需保存，问题须引用正文；先关注会影响主线理解或结局的问题，次要细节作为建议，不反复要求审稿通过。整场改写用rewrite；指定词句用patch并按需同步speechEdits，保留其余内容与旧版。draft.parentId 只能是 revisions 中已有版本 id，第一版省略，不能填写方向 id。每次保存或改写后使用返回的最新 version 和 revisions 最后一个 id，后续操作不得沿用旧版本。采用用requestStoryApproval，不代用户确认资料、问题保留或观众反馈。",
      parameters: z.toJSONSchema(z.object({ expectedVersion: z.number().int().nonnegative(), action: storyActionSchema }), { target: "draft-07", io: "input" }),
      async execute(_id, params) { const input = params as { expectedVersion: number; action: unknown }; return json(await story.apply(input.expectedVersion, input.action)); },
    });
    if (story?.requestApproval) tools.push({
      name: "requestStoryApproval", label: "确认采用故事", executionMode: "sequential",
      description: "候选保存后调用，在聊天里展示指定故事版本和已有审稿建议的采用确认卡片并等待用户点击；确认后自动保存采用记录，返回 approved。不要让用户自行去故事工作台寻找按钮。暂不采用、跳过或取消均不授权后续制作。已采用版本不会重复询问。",
      parameters: z.toJSONSchema(storyApprovalSchema, { target: "draft-07", io: "input" }),
      async execute(id, params, signal) {
        const { revisionId } = storyApprovalSchema.parse(params);
        const result = await story.requestApproval!(id, revisionId, signal);
        if (result && typeof result === "object" && "approved" in result && result.approved === true) readRevisionId = revisionId;
        return json(result);
      },
    });
    if (story?.requestDecision) tools.push({
      name: "requestStoryDecision", label: "确认故事创作选择", executionMode: "sequential",
      description: "confirmFramework 传 frameworks 最后一项的 id，等待用户确认并选择展开范围，不支持自动决定。framework 保存框架，expansion 保存样稿或分集大纲。在 decision 中指定故事创作选择，并在聊天中请用户确认资料理解、比较并选择已保存的故事方向，或按展示的理由保留审稿问题。confirmSource 传资料 id；chooseDirection 的 decision 只含 type 字段，用于展示全部候选，不传方向 id，不代用户选定；已有方向直接返回，仅用户明确改选时传 reconsider:true；release 传 value 展示并保存用户提供的发布反馈，不执行对外发布；decideIssue 传 reviewId、issueId、reason，理由须展示给用户确认。返回 applied: true 才表示决定已保存；跳过或暂不决定时等待，不循环追问。已有明确决定不重复询问。采用定稿用 requestStoryApproval。",
      parameters: z.toJSONSchema(storyDecisionParameters, { target: "draft-07", io: "input" }),
      async execute(id, params, signal) {
        const { decision } = storyDecisionParameters.parse(params);
        return json(await story.requestDecision!(id, decision, signal));
      },
    });
    return tools;
  },
};

export default plugin;
