import { createHash } from "node:crypto";
import { dirname } from "node:path";
import { mkdir, readFile } from "@toonflow/file";
import type { FfprobeData } from "@toonflow/ffmpeg/types";
import { Router } from "express";
import { z } from "zod";
import { audioGenerationSchema, imageGenerationSchema, isMidjourneyModel, videoGenerationSchema } from "@toonflow/tool-media-generation/runtime";
import { videoStoryboardSchema, compileVideoStoryboard, visualModifiersSchema, compileVisualModifiers } from "@toonflow/tools-scaffold/runtime";
import { validateFields } from "@/lib/middleware";
import { success, error } from "@/lib/responseFormat";
import u from "@/utils";
import { resolveDirectorPalette } from "@/utils/media/directorMatch";
import { createWorkspaceFfmpeg } from "@/utils/ffmpeg";
import { looksLikePersonShot } from "@/utils/media/generation";
import { assertAssetsReady } from "@/utils/media/flow";
import { listProjectCharacters, readCastingReference, readProjectAsset } from "@/utils/media/projectCast";
import { readCharacterContracts } from "@/utils/media/assetContract";
import { authEnabled } from "@/utils/tenant";
import { resolveWorkspacePath } from "@/utils/workspace/files";
import { translateMessage, validationOptions } from "@/lib/i18n";

const imageMime = (path: string) => /\.png$/i.test(path) ? "image/png" : /\.webp$/i.test(path) ? "image/webp" : "image/jpeg";

/**
 * 从上一镜末帧续拍：抽出真实末帧作为 firstFrame，让下一镜继承空间、光向与人物位置。
 * 只接受工作区内视频，抽帧失败明确报错，不静默降级成纯文本生成。
 */
async function lastFrameReference(cwd: string, source: string) {
  const file = await resolveWorkspacePath(cwd, source);
  if (!/\.(mp4|mov|webm|mkv|m4v)$/i.test(source)) throw Object.assign(new Error("续接素材必须是工作区内的视频文件"), { status: 400 });
  const ffmpeg = await createWorkspaceFfmpeg(cwd);
  const probe = await new Promise<FfprobeData>((resolve, reject) => ffmpeg.ffprobe(file.path, (probeError, data) => probeError ? reject(probeError) : resolve(data)));
  if (!probe.streams.some(stream => stream.codec_type === "video")) throw Object.assign(new Error("续接素材没有视频画面，无法取末帧"), { status: 400 });
  const duration = Number(probe.format.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw Object.assign(new Error("无法读取续接素材的时长"), { status: 400 });
  const path = `assets/continuity/${createHash("sha256").update(`${source}:${duration}`).digest("hex").slice(0, 16)}-last.png`;
  const target = await resolveWorkspacePath(cwd, path, true);
  await mkdir(dirname(target.path), { recursive: true });
  await new Promise<void>((resolve, reject) => ffmpeg(file.path)
    .seekInput(Math.max(0, duration - 0.08))
    .frames(1)
    .on("error", reject)
    .on("end", () => resolve())
    .save(target.path));
  return { path, mimeType: "image/png" };
}

/** 影调参考只接受工作区内的图片；用途由 prompt 末尾的 STYLEONLY 段限定，不接管身份与场景。 */
async function styleReferenceInput(cwd: string, source: string) {
  await resolveWorkspacePath(cwd, source);
  if (!/\.(png|jpe?g|webp)$/i.test(source)) throw Object.assign(new Error("影调参考必须是工作区内的图片（png/jpg/webp）"), { status: 400 });
  return { path: source, mimeType: imageMime(source) };
}

interface WorldEntry {
  eras?: Record<string, { label?: string; must?: string[]; never?: string[]; garments?: string; spaces?: string; bannedWords?: string[] }>;
}

/**
 * 年代锚点：故事跨年代时，模型默认给出的「泛旧感」会把 2026 年拍成七八十年代。
 * 提示词写明年代后，按 assets/world.json 的清单把该年代必须有与绝不能有的物件注进去。
 */
async function eraAnchor(cwd: string, prompt: string): Promise<string> {
  const file = await resolveWorkspacePath(cwd, "assets/world.json").catch(() => null);
  if (!file) return "";
  let world: WorldEntry;
  try {
    world = JSON.parse(await readFile(file.path, "utf8")) as WorldEntry;
  } catch {
    return "";
  }
  const eras = world.eras ?? {};
  for (const [key, spec] of Object.entries(eras)) {
    if (!prompt.includes(key)) continue;
    const must = (spec.must ?? []).join("、");
    const never = (spec.never ?? []).join("、");
    const extra = spec as { garments?: string; spaces?: string; bannedWords?: string[] };
    return [
      `ERA ${key}：${spec.label ?? ""}`,
      must ? `必须出现该年代的物件：${must}` : "",
      never ? `不得出现：${never}` : "",
      extra.garments ? `服装：${extra.garments}` : "",
      extra.spaces ? `空间：${extra.spaces}` : "",
      extra.bannedWords?.length ? `以下词会把这幕带回旧年代，禁止使用：${extra.bannedWords.join("、")}` : "",
      "旧只属于建筑本身，不扩散到人物穿着、随身工具与日用品。",
    ].filter(Boolean).join("\n");
  }
  return "";
}

interface LookEntry {
  director?: string;
  name?: string;
  note?: string;
}

/**
 * 项目级影调：工作区 `assets/look.json` 里存一位导演，之后每次生成自动带上他的光影与色板约束，
 * 不用逐镜重复选风格。已经带 LOOK 标记的请求不重复叠加。
 */
async function projectLook(cwd: string): Promise<string> {
  // 新建项目还没有 assets 目录，缺省允许上级缺失，否则整个生成接口会被 ENOENT 打成 404。
  const file = await resolveWorkspacePath(cwd, "assets/look.json", true);
  let entry: LookEntry;
  try {
    entry = JSON.parse(await readFile(file.path, "utf8")) as LookEntry;
  } catch {
    return "";
  }
  if (!entry.director) return "";
  try {
    const record = JSON.parse(await readFile(await resolveDirectorPalette(entry.director), "utf8")) as {
      name?: string;
      palette?: { primary?: { hex: string; name?: string; ratio?: number }[] };
      lighting?: Record<string, string>;
      profile?: Record<string, string>;
    };
    const colors = (record.palette?.primary ?? []).slice(0, 4)
      .map(color => `${color.name ?? ""} ${color.hex}${color.ratio ? ` ${Math.round(color.ratio * 100)}%` : ""}`)
      .join("、");
    const light = record.lighting ?? {};
    return [
      `LOOK: 影调参照 ${record.name ?? entry.name ?? entry.director}${entry.note ? `（${entry.note}）` : ""}`,
      colors ? `主色与占比：${colors}` : "",
      light.key_light ? `主光：${light.key_light}` : "",
      light.highlight_tint ? `高光偏色：${light.highlight_tint}` : "",
      light.shadow_tint ? `阴影偏色：${light.shadow_tint}` : "",
      light.contrast_ratio ? `对比：${light.contrast_ratio}` : "",
      record.profile?.avoid ? `避免：${record.profile.avoid}` : "",
      "色彩由环境、光源与材质承载，按上述比例组织色块面积，不用全局滤镜替代。",
    ].filter(Boolean).join("\n");
  } catch {
    return "";
  }
}

interface CastEntry {
  name?: string;
  identity?: string;
  wardrobe?: string;
  references?: string[];
}

/**
 * 项目角色先按资产 ID 或戏中名取已采用的定妆参考；独立的文件角色卡沿用原入口。
 */
async function loadCast(cwd: string, names: string[], looks: Record<string, string>, declared: string, replacementImage: boolean) {
  const images: { path: string; mimeType: string }[] = [];
  const notes: string[] = [];
  const wardrobes: string[] = [];
  const actors = (await readCharacterContracts(cwd)).filter(actor => actor.libraryId);
  const projectCharacters = Object.keys(looks).length ? listProjectCharacters(cwd) : [];
  if (Object.keys(looks).some(id => !names.includes(id))) throw Object.assign(new Error("造型选择的键须为 cast 中的角色"), { status: 400 });
  for (const name of new Set(names)) {
    if (Object.hasOwn(looks, name)) {
      const look = await readProjectAsset(cwd, { assetId: looks[name] });
      const owner = projectCharacters.find(item => item.id === look.attributes?.wornBy);
      if (look.type !== "Wardrobe" || look.attributes?.characterLook !== true || !owner || ![owner.id, owner.name, owner.libraryId].includes(name)) throw Object.assign(new Error("所选造型不属于该角色"), { status: 400 });
      const frame = look.referenceImages.find((image: { mediaId: string }) => image.mediaId === look.attributes.authoritativeReference);
      if (!frame || look.approvalStatus !== "approved") throw Object.assign(new Error(`请先采用「${look.name}」及其穿着定装图`), { status: 409 });
      images.push({ path: frame.path, mimeType: frame.mimeType });
      notes.push(`${owner.name}：采用「${look.name}」定装图中的人物身份与妆造`);
      wardrobes.push(`${owner.name} 穿${look.name} ${look.description ?? ""}`);
      continue;
    }
    const byId = actors.find(actor => actor.assetId === name || actor.libraryId === name);
    const matches = byId ? [byId] : actors.filter(actor => actor.name === name || actor.actorName === name);
    if (matches.length > 1) throw Object.assign(new Error(`「${name}」对应多位演员，请用项目角色的资产 ID 指定`), { status: 409 });
    const actor = matches[0];
    if (actor?.assetId) {
      if (declared && declared.trim() !== actor.wardrobe?.trim()) {
        if (!replacementImage) throw Object.assign(new Error("本镜服装与旧角色卡不同，请传入本套定装图或在 wardrobeByCharacter 选择造型"), { status: 400 });
        notes.push(`${actor.name}：身份与本镜穿搭沿用本次提供的定装图`);
        continue;
      }
      const reference = await readCastingReference(cwd, actor.assetId, actor.referenceMediaId);
      if (!images.some(image => image.path === reference.path)) {
        images.push({ path: reference.path, mimeType: reference.mimeType });
        for (const path of actor.references) {
          await resolveWorkspacePath(cwd, path);
          if (!images.some(image => image.path === path)) images.push({ path, mimeType: imageMime(path) });
        }
        if (actor.wardrobe) wardrobes.push(`${actor.name} 穿${actor.wardrobe}`);
        notes.push(`${actor.name}：沿用已选演员的面部身份和体型，本镜服装与表演遵循当前项目设定`);
      }
      continue;
    }
    const file = await resolveWorkspacePath(cwd, `assets/cast/${name}.json`);
    let entry: CastEntry;
    try {
      entry = JSON.parse(await readFile(file.path, "utf8")) as CastEntry;
    } catch {
      throw Object.assign(new Error(`角色档案 ${name}.json 无法解析`), { status: 400 });
    }
    if (declared && declared.trim() !== entry.wardrobe?.trim()) {
      if (!replacementImage) throw Object.assign(new Error("本镜服装与旧角色卡不同，请提供本套定装图"), { status: 400 });
      notes.push(`${entry.name ?? name}：沿用本次提供的定装图`);
      continue;
    }
    const references = Array.isArray(entry.references) ? entry.references : [];
    if (!references.length) throw Object.assign(new Error(`角色档案 ${name} 没有 references，无法锁定身份`), { status: 400 });
    for (const reference of references) {
      await resolveWorkspacePath(cwd, reference);
      images.push({ path: reference, mimeType: imageMime(reference) });
    }
    const label = entry.name ?? name;
    notes.push(`${label}：${[entry.identity, entry.wardrobe].filter(Boolean).join("；")}。脸型、年龄与定妆按该角色档案`);
    if (entry.wardrobe?.trim()) wardrobes.push(`${label} 穿${entry.wardrobe.trim()}`);
  }
  return {
    images,
    note: notes.length ? `CAST: ${notes.join("；")}。以上角色参考按所列次序对应人物。` : "",
    wardrobe: wardrobes.join("；"),
  };
}

/**
 * 服装锁：图生视频在蹲下、起立、走远时会把下装与鞋履「省」掉，一句「保持同一服装」模型无法执行。
 * 有角色档案或提示词里写了 WARDROBE 就逐项列出；否则退回首帧可见服装，并禁止改短、赤脚、丢鞋。
 */
const lowerBodyAction = /蹲|坐|跪|起立|起身|站起|躺|爬|走|跑|跳|迈步|\bsquat\b|\bsit\b|\bkneel\b|\bwalk\b|\brun\b|\bstand up\b/i;

function withWardrobeLock(prompt: string, items: string) {
  if (/WARDROBELOCK\s*[:：]/.test(prompt)) return prompt;
  const body = items.trim()
    ? `WARDROBELOCK 本镜人物的完整着装固定为：${items.trim()}。按动作延续衣物与配饰的款式、材质及穿着状态。只在指定的穿脱动作或换装节拍改变。`
    : "WARDROBELOCK 本镜人物按首帧里已出现的完整着装逐帧保持：上衣、下装、鞋履与配饰一件不少；不得把长裤改短、不得赤脚、不得让鞋履消失；蹲下、坐下、起身、走远之后仍须完整穿着。";
  return `${prompt}\n\n${body}`;
}

/**
 * 肤质路径：资产与定妆永远是 clean（干净基准，四视图必须能当长期参考）；
 * 其余镜头跟随项目 assets/visual.json 的 skinFinish，请求可临时覆盖。
 */
async function resolveSkinFinish(cwd: string, isAsset: boolean, override?: string) {
  if (isAsset) return "clean" as const;
  if (override === "clean" || override === "natural") return override;
  try {
    const file = await resolveWorkspacePath(cwd, "assets/visual.json");
    const config = JSON.parse(await readFile(file.path, "utf8")) as { skinFinish?: string };
    if (config.skinFinish === "natural" || config.skinFinish === "clean") return config.skinFinish;
  } catch { /* 没有配置文件就按资产口径 */ }
  return "clean" as const;
}

export default Router().post("/", validateFields({
  requestId: z.string().uuid().optional(), directory: z.string().min(1).max(4096), mediaType: z.enum(["image", "video", "audio"]),
  canvasTest: z.boolean().optional(),
  wardrobeByCharacter: z.record(z.string().trim().min(1).max(120), z.string().trim().min(1).max(128)).optional(),
  cast: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
}), async (req, res) => {
  const { directory, mediaType, requestId, canvasTest, continueFrom, styleReference, cast, wardrobeByCharacter = {}, skinFinish, ...raw } = req.body;
  if (canvasTest && (!authEnabled() || mediaType !== "video" || raw.purpose !== "standalone" || raw.shotId)) return res.status(400).json(error("画布试生成仅用于独立视频节点", null, 400));
  const cwd = await u.workspace.resolveWorkspace(req, directory);
  let request: Record<string, unknown> = { ...raw };
  const plan = raw.storyboard === undefined ? undefined : videoStoryboardSchema.safeParse(raw.storyboard);
  if (plan && (!plan.success || mediaType !== "video")) return res.status(400).json(error("视频分镜编排无效", plan.success ? null : plan.error.issues, 400));
  // 分镜也进入现有年代、人物与服装检查；实际正文仍由提交层统一编译一次。
  const modifiers = raw.visualModifiers === undefined ? undefined : visualModifiersSchema.safeParse(raw.visualModifiers);
  if (modifiers && !modifiers.success) return res.status(400).json(error("生成修饰无效", modifiers.error.issues, 400));
  const authoredPrompt = compileVisualModifiers(compileVideoStoryboard(String(raw.prompt ?? ""), plan?.success ? plan.data : undefined), modifiers?.success ? modifiers.data : undefined, plan?.success ? plan.data.shots : []);
  if (mediaType !== "audio" && !raw.shotId && !authoredPrompt.trim() && !(Array.isArray(raw.referenceViews) && raw.referenceViews.length)) {
    return res.status(400).json(error("独立素材须提供生成提示词或有效的工坊设置", null, 400));
  }
  const hasIdentityReference = (Array.isArray(raw.images) && raw.images.length > 0) || Boolean(raw.firstFrame) || typeof continueFrom === "string";

  // 肤质路径：资产与定妆固定 clean，其余按项目 assets/visual.json，请求可覆盖。
  if (mediaType !== "audio" && !String(request.prompt ?? "").includes("PHOTOGRAPHICBASELINE")) {
    const finish = await resolveSkinFinish(cwd, raw.purpose === "asset", typeof skinFinish === "string" ? skinFinish : undefined);
    request = { ...request, prompt: `SKIN: ${finish}\n\n${request.prompt ?? ""}` };
  }

  // 年代锚点：提示词写明年代才注入，避免把现代故事拍成旧年代。
  if (mediaType !== "audio" && !String(request.prompt ?? "").includes("ERA ")) {
    const era = await eraAnchor(cwd, authoredPrompt);
    if (era) request = { ...request, prompt: `${era}\n\n${request.prompt ?? ""}` };
  }

  // 项目影调：整片只设一次，之后每镜自动继承，避免逐镜重复描述风格。
  if (mediaType !== "audio" && !String(request.prompt ?? "").includes("LOOK:")) {
    const look = await projectLook(cwd);
    if (look) request = { ...request, prompt: `${look}\n\n${request.prompt ?? ""}` };
  }

  // 角色档案：先按名解析，把定妆参考和身份说明并进请求。
  const declared = /(?:^|\n)\s*WARDROBE\s*[:：]\s*([^\n]+)/i.exec(authoredPrompt)?.[1]?.trim() ?? "";
  if (Object.keys(wardrobeByCharacter).length && (!cast?.length || declared || raw.shotId)) throw Object.assign(new Error("独立生成的造型须对应 cast，正式镜头请在镜头规格中选择造型；同一请求只指定一份造型依据"), { status: 400 });
  let castWardrobe = "";
  if (Array.isArray(cast) && cast.length && mediaType !== "audio") {
    const resolved = await loadCast(cwd, cast.map((name: string) => name.trim()), wardrobeByCharacter, declared, !!raw.firstFrame || !!raw.images?.length);
    castWardrobe = resolved.wardrobe;
    // 用 request.prompt 而不是 raw.prompt：年代锚点与项目影调已经写进去了，这里重建会把它们丢掉。
    request = {
      ...request,
      images: [...(Array.isArray(raw.images) ? raw.images : []), ...resolved.images],
      prompt: `${resolved.note}\n\n${request.prompt ?? raw.prompt ?? ""}`,
    };
  }

  // 影调参考不能顶替身份参考：先按原始请求判定，人物镜仍然要求真正的角色图。
  if (typeof styleReference === "string" && mediaType === "video" && raw.purpose !== "asset" && !hasIdentityReference && !(Array.isArray(cast) && cast.length) && looksLikePersonShot(authoredPrompt)) {
    throw Object.assign(new Error("人物镜头不能只给影调参考：请另传角色定妆图（images）、角色档案（cast）或上一镜末帧（continueFrom）"), { status: 400 });
  }
  // 影调图永远放在最后，STYLEONLY 的「最后一张」才指得准。
  const conciseVisual = typeof raw.modelId === "string" && isMidjourneyModel(raw.modelId);
  if (typeof styleReference === "string" && mediaType !== "audio") {
    const style = await styleReferenceInput(cwd, styleReference);
    request = {
      ...request,
      images: [...(Array.isArray(request.images) ? request.images : []), style],
      ...(conciseVisual ? {} : { prompt: `${request.prompt ?? ""}\n\nSTYLEONLY: 最后一张参考图只提供影调、对比、色彩与成像质感，不提供人物身份、服装、场景内容或构图；不得复制其中的人物与地点。` }),
    };
  }
  if (mediaType === "video" && typeof continueFrom === "string" && !request.firstFrame) {
    request = { ...request, firstFrame: await lastFrameReference(cwd, continueFrom) };
  }

  // 资产门禁：拆过清单却还没建角色卡就进生成，等于让每一镜重新选角。
  // 要动下半身的镜头额外要求四视图，因为单张定妆撑不住蹲下、走远。
  if (mediaType === "video" && raw.purpose !== "asset" && !/ASSETGATE\s*[:：]/i.test(authoredPrompt)) {
    const gate = await assertAssetsReady(cwd, { needsLowerBody: lowerBodyAction.test(authoredPrompt) });
    if (!gate.ok) throw Object.assign(new Error(gate.message), { status: 400 });
  }

  // 服装锁：人物视频只要有下半身动作，就必须有服装依据，否则图生视频会把裤子和鞋省掉（实测：走远时整条裤子消失）。
  if (mediaType === "video" && raw.purpose !== "asset" && looksLikePersonShot(authoredPrompt)) {
    const wardrobe = declared || castWardrobe;
    if (!wardrobe && lowerBodyAction.test(authoredPrompt)) {
      throw Object.assign(new Error("这一镜含人物的下半身动作（蹲下、坐下、起身、走动、奔跑等），但没有服装依据：图生视频会把下装与鞋履省掉，生成后才发现只能整段重做。请二选一——①建 assets/cast/<角色>.json，写清 wardrobe（上衣、下装、鞋履、配饰）并配定妆参考图，用 cast 传入；②在提示词里写一行「WARDROBE: 米白棉麻衬衫、浅蓝直筒牛仔裤、深棕皮质凉鞋」"), { status: 400 });
    }
    if (!conciseVisual) request = { ...request, prompt: withWardrobeLock(String(request.prompt ?? ""), wardrobe) };
  }

  const parsed = (mediaType === "image" ? imageGenerationSchema : mediaType === "audio" ? audioGenerationSchema : videoGenerationSchema).safeParse(request, validationOptions());
  if (!parsed.success) {
    res.status(400).json(error("参数错误", parsed.error.issues.map(issue => ({ ...issue, message: translateMessage(issue.message) })), 400));
    return;
  }
  if (authEnabled() && mediaType !== "audio") {
    const job = await u.mediaJobs.enqueueMedia(cwd, mediaType, parsed.data, requestId ?? crypto.randomUUID(), canvasTest);
    return res.status(202).json(success({ jobId: job.id }));
  }
  const controller = new AbortController();
  const close = () => controller.abort();
  res.once("close", close);
  req.once("aborted", close);
  req.socket.once("close", close);
  try {
    const files = await u.mediaGeneration.generateMedia(cwd, mediaType, parsed.data, controller.signal);
    if (!res.destroyed) res.json(success(files));
  } finally {
    res.off("close", close);
    req.off("aborted", close);
    req.socket.off("close", close);
  }
});
