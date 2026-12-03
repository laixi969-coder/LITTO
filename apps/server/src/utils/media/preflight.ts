import { readCharacterContracts } from "@/utils/media/assetContract";
import { mkdir, readFileSync, stat } from "@toonflow/file";
import { resolveDirectorPalette } from "@/utils/media/directorMatch";
import { getStatus } from "@/utils/ffmpeg";
import { resolveWorkspacePath } from "@/utils/workspace/files";
import { coverageCheck, readCoverage } from "@/utils/media/coverage";
import { dailySpend } from "@/utils/media/spend";
import { readBlockingBoards } from "@/utils/media/blocking";
import type { BlockingScope } from "@toonflow/tools-scaffold/runtime";
import { inspectVideoPrompt } from "@/utils/media/videoPrompt";
import { evaluateMotionBudget } from "@toonflow/tool-media-generation/runtime";

export type CheckLevel = "block" | "warn" | "info";

export interface CheckItem {
  key: string;
  level: CheckLevel;
  passed: boolean;
  detail: string;
  /** 该检查对应哪条技能规则，便于回溯为什么要有这一项 */
  rule?: string;
}

async function exists(path: string) {
  return stat(path).then(info => info.isFile()).catch(() => false);
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/**
 * 开拍前检查：把技能里靠人记的规则变成可执行的清单。
 * 技能文档写得再好，不落到「不满足就拦」这一步就只是摆设；
 * 这里只查能用文件与配置验证的事实，不猜创作意图。
 */
export async function preflight(cwd: string, options: { blockingScope?: BlockingScope; shotSpec?: Record<string, string | undefined>; clips?: string[]; prompt?: string; duration?: number } = {}) {
  const items: CheckItem[] = [];
  if (options.prompt) {
    const review = inspectVideoPrompt(options.prompt, options.duration);
    if (review.applicable) items.push({ key: "videoPrompt", level: "block", passed: !review.errors.length, detail: review.errors.join("；") || "五板块完整，时间线与总时长一致；画质尚需实际生成验收", rule: "视频导演提示词结构" });
    if (review.warnings.length) items.push({ key: "videoPromptAdvice", level: "warn", passed: false, detail: review.warnings.join("；"), rule: "视频导演提示词建议" });
  }

  // 1. 项目影调是否已定：没有 look 就每镜各写各的，全片会散。
  const lookPath = await resolveWorkspacePath(cwd, "assets/look.json").then(item => item.path).catch(() => "");
  const look = lookPath ? await readJson<{ director?: string; note?: string }>(lookPath) : null;
  const paletteFile = look?.director ? await resolveDirectorPalette(look.director).catch(() => "") : "";
  items.push({
    key: "look",
    level: "warn",
    passed: Boolean(look?.director && paletteFile && await exists(paletteFile)),
    detail: look?.director
      ? (await exists(paletteFile) ? `影调参照 ${look.director}，色卡已找到` : `look.json 指向的色卡 ${look.director} 不存在`)
      : "未设 assets/look.json，全片缺少统一影调，各镜会各写各的",
    rule: "导演色卡库 → 项目级影调",
  });

  // 2. 角色档案：有 draft 标记的参考图会把上一版的缺陷带进新片。
  const characters = await readCharacterContracts(cwd);
  const usable = characters.filter(item => item.usable).length;
  const drafts = characters.filter(item => item.quality === "draft").map(item => item.name);
  items.push({
    key: "cast",
    level: characters.length ? (usable ? "info" : "block") : "warn",
    passed: usable > 0,
    detail: characters.length
      ? `${characters.length} 份角色档案，可用 ${usable} 份${drafts.length ? `，草稿 ${drafts.join("、")}` : ""}`
      : "没有角色档案，人物镜将无法锁定身份",
    rule: "角色档案 cast",
  });

  // 3. 资产先行：没有资产清单就等于没有做前置拆解，直接进分镜必然漂移。
  const planPath = await resolveWorkspacePath(cwd, "assets/assetPlan.json").then(item => item.path).catch(() => "");
  const plan = planPath ? await readJson<{ items?: { kind: string; name: string }[] }>(planPath) : null;
  const planned = plan?.items ?? [];
  const plannedCharacters = planned.filter(item => item.kind === "character").length;
  items.push({
    key: "assetPlan",
    level: planned.length ? "info" : "warn",
    passed: planned.length > 0,
    detail: planned.length
      ? `资产清单 ${planned.length} 项（角色 ${plannedCharacters}），其中角色档案 ${characters.length} 份`
      : "没有 assets/assetPlan.json，说明还没从剧本拆资产；先拆再进分镜，否则每镜重新选角搭景",
    rule: "资产先行：角色卡／场景／道具 → 分镜",
  });
  if (planned.length && plannedCharacters > 0 && characters.length < plannedCharacters) {
    items.push({
      key: "castCoverage",
      level: "warn",
      passed: false,
      detail: `清单里 ${plannedCharacters} 个角色，只有 ${characters.length} 份档案，缺的会在分镜阶段每镜漂移`,
      rule: "角色卡先于分镜",
    });
  }

  // 3.5 对白覆盖：说话人不在画、自己又没有独立镜头，成片里必然出现「听见 B 的声音却一直看着 A 的脸」。
  items.push(coverageCheck((await readCoverage(cwd))?.shots));

  // 3.55 走位：空间没定，关键帧再准也接不上；机位跨在轴线两侧剪起来就是跳轴。
  const boards = await readBlockingBoards(cwd, options.blockingScope);
  const selected = !options.blockingScope && boards.length > 1 && (options.shotSpec || options.prompt) ? [] : boards;
  const cameraCount = selected.reduce((sum, board) => sum + (board.cameras?.length ?? 0), 0);
  const crossing = selected.filter(board => board.axis?.crossing);
  let blockingDetail = "本场尚无走位板。复杂调度可补本场机位，简单镜头沿用已有分镜。";
  if (!selected.length && boards.length) blockingDetail = "本次只预检一个镜头，传 blockingScope 选定所属场次。";
  if (cameraCount) blockingDetail = `已按场分别核对 ${selected.length} 张走位板、${cameraCount} 个机位，未发现机位跨轴`;
  if (crossing.length) blockingDetail = crossing.map(board => {
    const sides = board.cameras?.map(camera => `${camera.id} ${camera.side > 0 ? "A侧" : camera.side < 0 ? "B侧" : "轴上"}`).join("、");
    return `${board.scene?.name ?? "场次"}（${board.blockingScope?.sceneId ?? "旧走位板"}）机位跨轴：${sides}`;
  }).join("；");
  items.push({
    key: "blocking",
    level: crossing.length ? "block" : "info",
    passed: cameraCount > 0 && !crossing.length,
    detail: blockingDetail,
    rule: "场次走位板与 180° 轴线",
  });

  // 3.6 消耗：项目今天烧了多少，和「这一批要多少」是两个数，混在一起就会以为没花多少。
  const spend = await dailySpend(cwd).catch(() => null);
  if (spend) {
    items.push({
      key: "spend",
      level: spend.seconds > 600 ? "warn" : "info",
      passed: true,
      detail: `最近 24 小时：${spend.calls} 次视频请求（失败 ${spend.failed}），成功 ${spend.seconds} 秒，约 ${spend.credits} 积分。批量前先用 /api/ai/media/estimate 报价`,
      rule: "生成前报价，避免无声消耗",
    });
  }

  // 4. 镜头规格完整度：缺项会让模型自己猜景别与运镜。
  if (options.shotSpec) {
    const required = ["shotSize", "cameraMove", "lighting", "action"];
    const missing = required.filter(key => !String(options.shotSpec?.[key] ?? "").trim());
    items.push({
      key: "shotSpec",
      level: missing.length ? "warn" : "info",
      passed: missing.length === 0,
      detail: missing.length ? `缺少 ${missing.join("、")}，模型会自行补空` : "景别/运镜/光线/动作齐备",
      rule: "镜头规格 shotSpec",
    });
  }

  // 4.5 运动预算与夜景防美化提醒：生成前预警过载与常见跨模型跑偏，不硬拦截。
  if (options.shotSpec || options.prompt) {
    const budget = evaluateMotionBudget({
      prompt: options.prompt,
      shotSpec: options.shotSpec,
      duration: options.duration,
    });
    const parts = `主体${budget.breakdown.subject}+运镜${budget.breakdown.camera}+环境${budget.breakdown.environment}，时长×${budget.breakdown.durationMultiplier}，修正+${budget.breakdown.modifiers}`;
    items.push({
      key: "motionBudget",
      level: budget.overloaded ? "warn" : "info",
      passed: !budget.overloaded,
      detail: budget.overloaded
        ? `运动预算 ${budget.score} 超出建议上限 ${budget.ceiling}（${parts}）；${budget.advice.join("；")}`
        : `运动预算 ${budget.score}/${budget.ceiling}（${parts}），动作与运镜负荷可控`,
      rule: "运动预算与单镜负荷控制",
    });
    if (budget.nightBeautifyRisk) {
      items.push({
        key: "nightLighting",
        level: "warn",
        passed: false,
        detail: budget.nightAdvice,
        rule: "夜景外景防自动美化",
      });
    }
  }

  // 5. 合成前置：片段是否都存在且能在本地处理。
  if (options.clips?.length) {
    const missing: string[] = [];
    for (const clip of options.clips) {
      const resolved = await resolveWorkspacePath(cwd, clip).then(item => item.path).catch(() => "");
      if (!resolved || !await exists(resolved)) missing.push(clip);
    }
    items.push({
      key: "clips",
      level: missing.length ? "block" : "info",
      passed: missing.length === 0,
      detail: missing.length ? `${missing.length} 个片段不存在：${missing.slice(0, 3).join("、")}` : `${options.clips.length} 个片段均可读`,
      rule: "composeFilm 合成",
    });
  }

  // 6. 本地渲染能力：没有 ffmpeg 就连自检都跑不了。
  const { tools } = await getStatus().catch(() => ({ tools: { ffmpeg: { path: "" }, ffprobe: { path: "" } } })) as { tools: { ffmpeg: { path?: string }; ffprobe: { path?: string } } };
  const ffmpegReady = Boolean(tools.ffmpeg.path && tools.ffprobe.path);
  items.push({
    key: "ffmpeg",
    level: "info",
    passed: ffmpegReady,
    detail: ffmpegReady ? "本地 ffmpeg 可用，可做末帧续接、自检与合成" : "缺少 ffmpeg，续接、自检、合成三项都不可用",
    rule: "composeFilm / qc",
  });

  const blockers = items.filter(item => item.level === "block" && !item.passed);
  const warnings = items.filter(item => item.level === "warn" && !item.passed);
  return {
    ready: blockers.length === 0,
    summary: { total: items.length, blocked: blockers.length, warned: warnings.length },
    items,
  };
}
