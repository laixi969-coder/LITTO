import { mkdtemp, writeFile, rm } from "@toonflow/file";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Scope } from "../db.ts";
import { storage } from "../storage.ts";
import { probeFile, runCmd } from "../media-tools.ts";
import { notFound, sha256 } from "../util.ts";
import { qualityReviewPlan } from "@toonflow/tool-media-generation/runtime";
import { matchesAspect } from "@toonflow/providers/aspect";
import { continuityPredecessor } from "./state.ts";
import { handoffEvidence } from "./realism.ts";

const pending = new Map<string, Promise<any>>();
const slots = [Promise.resolve(), Promise.resolve()];
let nextSlot = 0;

export function mediaAspectIssue(s: Scope, item: Record<string, any>) {
  const request = item.meta?.parameters?.request ?? item.meta?.parameters ?? {};
  const pixels = typeof request.size === "string" ? /^(\d+)[x*](\d+)$/.exec(request.size) : null;
  const source = item.keyframeId && s.get("keyframes", item.keyframeId);
  const sourceMedia = source && s.get("media", source.mediaId);
  const expected = request.ratio || (pixels ? `${pixels[1]}:${pixels[2]}` : sourceMedia?.width && sourceMedia.height ? `${sourceMedia.width}:${sourceMedia.height}` : null);
  if (!expected) return null;
  const [width, height] = String(expected).split(":").map(Number);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return "请求画幅记录无效，请核对原请求，不能自动采用或重生成";
  const media = s.get("media", item.mediaId);
  if (!media?.width || !media.height) return `请求画幅 ${expected}，素材实际宽高尚未核验，请读取实际尺寸后再采用；不自动重生成`;
  if (!matchesAspect(media.width, media.height, String(expected), media.mime?.startsWith("video/") ? 16 : 0)) return `画幅不符：请求 ${expected}，实际 ${media.width}×${media.height}。原素材已保留，请核对画幅参数或选用已有正确版本；不自动裁剪、拉伸或重生成`;
  return null;
}

function basicQualityKey(mediaId: string, hash: string) {
  return sha256(JSON.stringify(["basicQuality4", mediaId, hash]));
}

type ToneStats = { luma: number; u: number; v: number; sat: number; ymax: number; ymin: number };

async function sampleTone(source: string, type: "keyframe" | "take", duration?: number): Promise<ToneStats | null> {
  const times = type === "take" && duration && duration > 0
    ? [...new Set([
        Math.min(0.3, Math.max(0, duration - 0.05)),
        duration / 2,
        Math.max(0, duration - 0.4),
      ].map(value => Number(value.toFixed(3))))]
    : [null];
  const values: ToneStats[] = [];
  for (const at of times) {
    const seek = at === null ? [] : ["-ss", String(at)];
    const output = await runCmd("ffmpeg", ["-hide_banner", "-v", "error", ...seek, "-i", source, "-frames:v", "1", "-vf", "signalstats,metadata=print:file=-", "-an", "-f", "null", "-"], AbortSignal.timeout(15000)).catch(() => null);
    if (!output || output.code !== 0) continue;
    const raw = `${output.out}\n${output.err}`;
    const read = (key: string) => {
      const match = new RegExp(`lavfi\\.signalstats\\.${key}=([\\d.]+)`).exec(raw) ?? new RegExp(`${key}=([\\d.]+)`).exec(raw);
      return match ? Number(match[1]) : NaN;
    };
    const luma = read("YAVG"), u = read("UAVG"), v = read("VAVG"), sat = read("SATAVG"), ymax = read("YMAX"), ymin = read("YMIN");
    if ([luma, u, v, sat, ymax, ymin].every(Number.isFinite)) values.push({ luma, u, v, sat, ymax, ymin });
  }
  if (!values.length) return null;
  const mean = (list: number[]) => Number((list.reduce((sum, value) => sum + value, 0) / list.length).toFixed(1));
  return {
    luma: mean(values.map(item => item.luma)),
    u: mean(values.map(item => item.u)),
    v: mean(values.map(item => item.v)),
    sat: mean(values.map(item => item.sat)),
    ymax: Math.max(...values.map(item => item.ymax)),
    ymin: Math.min(...values.map(item => item.ymin)),
  };
}

function inspectionPlan(s: Scope, shot: Record<string, any>, type: "keyframe" | "take") {
  const plan = qualityReviewPlan(shot, type);
  const source = shot.continuityFromShotId && continuityPredecessor(s, shot);
  return source ? { ...plan, handoff: handoffEvidence(s, source) } : plan;
}

/** ACT: 两路独立本地检测，不占供应商队列、不调用模型。结果落盘；进程退出后按同一素材恢复，不自动重试失败检测。 */
export function inspectProductionQuality(s: Scope, projectId: string, type: "keyframe" | "take", id: string) {
  const table = type === "take" ? "takes" : "keyframes";
  const item = s.get(table, id);
  const shot = item && s.get("shots", item.shotId);
  const media = item && s.get("media", item.mediaId);
  if (!item || !shot || !media || [item, shot, media].some(row => row.projectId !== projectId)) throw notFound("project output");
  const key = basicQualityKey(media.id, media.hash);
  const cached = item.meta?.basicQuality;
  if (cached?.key === key) return Promise.resolve({ ...cached, reused: true, aspectIssue: mediaAspectIssue(s, item), plan: inspectionPlan(s, shot, type) });
  const pendingKey = `${s.workspaceId}:${type}:${id}:${key}`;
  if (pending.has(pendingKey)) return pending.get(pendingKey)!;
  const slot = nextSlot++ % slots.length;
  const task = slots[slot]!.then(async () => {
    const directory = await mkdtemp(join(tmpdir(), "milimiliQuality"));
    let result: Record<string, any>;
    try {
      const bytes = await storage.get(media.storageKey);
      if (sha256(bytes) !== media.hash) throw new Error("素材内容与存储记录不一致，停止检查");
      const source = join(directory, "source");
      await writeFile(source, bytes);
      const probe = await probeFile(source);
      if (!probe?.hasVideo || !probe.width || !probe.height || type === "take" && (!probe.duration || probe.duration <= 0)) throw new Error("无法读取有效画面、尺寸或时长");
      const decoded = await runCmd("ffmpeg", ["-v", "info", "-xerror", "-threads", "2", "-i", source,
        ...(type === "take" ? ["-vf", "scale=320:-2,blackdetect=d=0.5:pix_th=0.02,freezedetect=n=-60dB:d=0.75"] : ["-frames:v", "1"]), "-an", "-f", "null", "-"], AbortSignal.timeout(120000));
      if (decoded.code !== 0) throw new Error("解码检测失败或超时，保留原片，需查看文件");
      const blackSegments = [...decoded.err.matchAll(/black_start:([\d.]+) black_end:([\d.]+) black_duration:([\d.]+)/g)]
        .map(match => ({ start: Number(match[1]), end: Number(match[2]), duration: Number(match[3]) }));
      const freezeSegments: { start: number; end: number }[] = [];
      let freezeStart: number | undefined;
      for (const match of decoded.err.matchAll(/freeze_(start|end):\s*([\d.]+)/g)) {
        if (match[1] === "start") freezeStart = Number(match[2]);
        else if (freezeStart !== undefined) { freezeSegments.push({ start: freezeStart, end: Number(match[2]) }); freezeStart = undefined; }
      }
      if (freezeStart !== undefined) freezeSegments.push({ start: freezeStart, end: probe.duration! });
      const tone = await sampleTone(source, type, probe.duration ?? undefined);
      // ACT: 低阈值仅定位近乎相同的连续帧；静机位、呼吸或纹理噪声均可能影响检测，不据此自动判断表演或口型。
      result = { key, mediaId: media.id, hash: media.hash, status: "checked", checkedAt: new Date().toISOString(), ...probe, blackSegments, freezeSegments, ...(tone ? { tone } : {}) };
    } catch (error) {
      result = { key, mediaId: media.id, hash: media.hash, status: "error", checkedAt: new Date().toISOString(), error: error instanceof Error ? error.message : String(error) };
    } finally { await rm(directory, { recursive: true, force: true }); }
    const current = s.get(table, id);
    if (!current || current.mediaId !== media.id) throw new Error("检查期间素材已变更，未写入旧结果");
    s.update(table, id, { meta: { ...current.meta, basicQuality: result } });
    return { ...result, reused: false, aspectIssue: mediaAspectIssue(s, current), plan: inspectionPlan(s, s.get("shots", item.shotId)!, type) };
  });
  slots[slot] = task.then(() => {}, () => {});
  pending.set(pendingKey, task);
  void task.finally(() => pending.delete(pendingKey)).catch(() => {});
  return task;
}

export function productionQualityView(s: Scope, projectId: string) {
  return (["keyframe", "take"] as const).flatMap(type => s.list(type === "take" ? "takes" : "keyframes", { projectId }).map(item => {
    const shot = s.get("shots", item.shotId)!;
    const basic = item.meta?.basicQuality;
    const media = s.get("media", item.mediaId);
    const current = media && basic?.key === basicQualityKey(media.id, media.hash);
    const warnings: string[] = [];
    const aspectIssue = mediaAspectIssue(s, item);
    if (aspectIssue) warnings.push(aspectIssue);
    if (current && basic.status === "checked") {
      if (basic.blackSegments?.length) warnings.push("检测到持续黑场，请确认是否为有意设计");
      if (basic.freezeSegments?.length) warnings.push("检测到至少0.75秒近乎不变的连续帧，请查看是否存在冻结延长；此信号不能证明动作或口型合格");
      if (type === "take" && basic.duration + 0.15 < shot.duration) warnings.push("素材短于计划使用时长");
      const resolution = item.meta?.parameters?.request?.resolution ?? item.meta?.parameters?.resolution;
      const side = Number(/^(\d+)p$/i.exec(resolution ?? "")?.[1]);
      if (side && Math.min(basic.width, basic.height) < side) warnings.push("源片实际尺寸低于请求分辨率");
      const tone = basic.tone as ToneStats | undefined;
      if (tone) {
        const darkText = [shot.lighting?.timeOfDay, shot.lighting?.exposure, shot.action, shot.title].filter(Boolean).join(" ");
        const allowDark = /夜|晚|深夜|凌晨|暗调|低调|剪影|熄灯|\bnight\b|\bdark\b|\blow[- ]?key\b|\bsilhouette\b/i.test(darkText);
        if (tone.ymax >= 252) warnings.push(`高光峰值 ${tone.ymax} 接近死白，请核对高光滚降细节`);
        if (tone.ymin <= 2) warnings.push(`暗部最低 ${tone.ymin} 已压死，请核对暗部层次`);
        if (tone.sat > 55) warnings.push(`平均饱和度 ${tone.sat.toFixed(0)} 偏高，容易显得像渲染图`);
        if (!allowDark && tone.luma < 55) warnings.push(`平均亮度 ${tone.luma.toFixed(0)} 偏暗发闷，请核对曝光`);
        if (!allowDark && tone.sat < 8) warnings.push(`平均饱和度 ${tone.sat.toFixed(0)} 偏灰，写实不等于抽干色彩`);
        if (type === "take") {
          const previousShot = continuityPredecessor(s, shot);
          const sameScene = previousShot && (
            (shot.sceneId && previousShot.sceneId === shot.sceneId)
            || (shot.source?.sceneId && previousShot.source?.sceneId === shot.source.sceneId)
          );
          if (sameScene) {
            const previousTake = previousShot.approvedTakeId
              ? s.get("takes", previousShot.approvedTakeId)
              : s.list("takes", { shotId: previousShot.id }, "created_at DESC, rowid DESC").find(row => row.meta?.basicQuality?.tone);
            const prevTone = previousTake?.meta?.basicQuality?.tone as ToneStats | undefined;
            if (prevTone) {
              const lumaDiff = Math.abs(tone.luma - prevTone.luma);
              if (lumaDiff > 42) warnings.push(`同场相邻镜亮度跳变（${prevTone.luma.toFixed(0)} → ${tone.luma.toFixed(0)}，差 ${lumaDiff.toFixed(0)}），请核对曝光连戏`);
              const colorShift = Math.max(Math.abs(tone.u - prevTone.u), Math.abs(tone.v - prevTone.v));
              if (colorShift > 12) warnings.push(`同场相邻镜冷暖色度跳变（偏移 ${colorShift.toFixed(1)}），请核对白平衡与色温连戏`);
            }
          }
        }
      }
    }
    return { targetType: type, targetId: item.id, shotId: shot.id, shotOrder: shot.ord, plan: qualityReviewPlan(shot, type),
      basic: current ? basic : null, warnings, automaticApproval: false };
  }));
}
