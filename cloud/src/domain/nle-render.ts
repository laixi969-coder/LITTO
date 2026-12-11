import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "@toonflow/file";
import { stillPanGraph } from "@toonflow/ffmpeg/stillPan";
import { z } from "zod";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, scoped, type Row, type Scope } from "../db.ts";
import { setTimeout } from "node:timers/promises";
import { probeFile, runCmd } from "../media-tools.ts";
import { saveMedia, storage } from "../storage.ts";
import { bad, conflict, now, sha256 } from "../util.ts";
import { gradeFilters, isNeutral } from "./grade.ts";
import { end, getEdit, resolveClip, validateTimeline, type EClip } from "./nle.ts";
import { assertSpeechExport, sequenceFingerprint } from "./finalQuality.ts";
import { requireNarrative } from "./narrativeGate.ts";

const r3 = (n: number) => Number(n.toFixed(3));
const ext = (mime: string | null) => ({ "video/mp4": "mp4", "video/webm": "webm", "audio/mpeg": "mp3", "audio/wav": "wav", "image/png": "png", "image/jpeg": "jpg" })[mime ?? ""] ?? "bin";
const esc = (p: string) => p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");

/** atempo only accepts 0.5..2 per instance. */
const atempo = (sp: number) => { const out: string[] = []; let x = sp; while (x > 2) { out.push("atempo=2"); x /= 2; } while (x < 0.5) { out.push("atempo=0.5"); x /= 0.5; } if (Math.abs(x - 1) > 1e-6 || !out.length) out.push(`atempo=${x.toFixed(4)}`); return sp === 1 ? [] : out; };

export const renderOptionsSchema = z.object({
    normalizeAudio: z.boolean().default(true), targetLufs: z.number().min(-40).max(-5).default(-16),
    burnSubtitles: z.boolean().default(false),
    /** 草稿导出仅供迭代预览，不进入检测与验收链；定稿导出不带此标记。 */
    draft: z.boolean().default(false),
    width: z.number().int().min(2).max(8192).multipleOf(2).optional(),
    height: z.number().int().min(2).max(8192).multipleOf(2).optional(),
}).refine(options => (options.width === undefined) === (options.height === undefined), "导出宽高须同时指定");
export type RenderOpts = z.input<typeof renderOptionsSchema>;

/** 单进程启动时只标记中断，不自动重做导出或重新生成素材。 */
export function recoverInterruptedRenders() {
    run("UPDATE renders SET status='FAILED', error=?, updated_at=? WHERE status='RUNNING'", "服务重启中断了导出，请使用原时间线重新 render；已有素材保留，无需重新生成", now());
}

export async function waitNleRender(s: Scope, renderId: string, signal?: AbortSignal) {
    const waiting = signal ? AbortSignal.any([signal, AbortSignal.timeout(31 * 60_000)]) : AbortSignal.timeout(31 * 60_000);
    while (true) {
        waiting.throwIfAborted();
        const render = s.get("renders", renderId);
        if (!render) throw bad("导出任务不存在");
        if (render.status !== "RUNNING") return render;
        await setTimeout(1000, undefined, { signal: waiting });
    }
}

export async function startNleRender(workspaceId: string, projectId: string, sequenceId: string, renderId: string, opts: RenderOpts, sourceFingerprint: string) {
    const s = scoped(workspaceId);
    const signal = AbortSignal.timeout(30 * 60_000);
    const assertCurrent = () => {
        signal.throwIfAborted();
        const render = s.get("renders", renderId);
        if (render?.status !== "RUNNING" || render.sequenceId !== sequenceId || render.projectId !== projectId)
            throw conflict("导出任务已结束或所属序列发生变化", "stale_render");
        if (!s.get("projects", projectId) || s.get("sequences", sequenceId)?.projectId !== projectId
            || render.manifest?.sourceFingerprint !== sourceFingerprint || sequenceFingerprint(s, sequenceId) !== sourceFingerprint)
            throw conflict("导出期间剪辑或采用素材已变化，请按当前时间线重新导出", "stale_render");
        return render;
    };
    let dir: string | undefined;
    try {
        const unchanged = !opts.draft ? await requireNarrative({ workspaceId, projectId, sequenceId }, signal) : undefined;
        assertCurrent();
        dir = mkdtempSync(join(tmpdir(), "milimili-nle-"));
        const media = await renderTimeline(s, sequenceId, dir, opts, undefined, signal);
        await saveMedia(workspaceId, projectId, readFileSync(media.file), {
            source: "render", duration: media.duration, signal, afterWrite: unchanged,
            onSaved(outputMediaId, outputHash) {
                const render = assertCurrent();
                s.update("renders", renderId, { status: "SUCCEEDED", media_id: outputMediaId, manifest: { ...render.manifest, outputMediaId, outputHash } });
            },
        });
    } catch (e) {
        if (s.get("renders", renderId)?.status === "RUNNING")
            s.update("renders", renderId, { status: "FAILED", error: signal.aborted ? "导出超过30分钟，已停止执行；已有素材保留，请检查时间线和服务器资源后重试" : (e instanceof Error ? e.message : String(e)).slice(0, 600) });
    } finally { if (dir) rmSync(dir, { recursive: true, force: true }); }
}

export async function renderTimeline(s: Scope, sequenceId: string, dir: string, opts: RenderOpts, previewWindow?: { start: number; end: number }, signal?: AbortSignal) {
    signal?.throwIfAborted();
    opts = renderOptionsSchema.parse(opts);
    const e = getEdit(s, sequenceId, false);
    validateTimeline(s, e);
    if (!opts.draft && !previewWindow) assertSpeechExport(s, sequenceId);
    // 在首次等待前固定源素材、镜头调色与字幕，所有片段按同一版时间线编码。
    const sources = new Map(e.clips.map(clip => {
        const source = resolveClip(s, clip);
        return [clip, { source, shot: clip.shotId ? s.get("shots", clip.shotId) : null, media: source.mediaId ? s.get("media", source.mediaId) : null,
            depthMap: clip.stillPan?.depthMapMediaId ? s.get("media", clip.stillPan.depthMapMediaId) : null }] as const;
    }));
    let width = opts.width ?? 0, height = opts.height ?? 0;
    const ff = await runCmd("ffmpeg", ["-version"], signal);
    if (ff.code !== 0) throw new Error("ffmpeg is not installed on the server; use the export package instead");
    const tracks = new Map(e.tracks.map((t) => [t.id, t]));
    const isAudible = (c: EClip) => {
        const track = tracks.get(c.trackId)!;
        return !track.muted && c.gainDb + track.gainDb > -60;
    };
    const mediaByClipId = new Map([...sources].map(([clip, item]) => [clip.id, item.media]));
    const dubbed = e.clips.filter(c => c.dialogueLineIndex !== undefined && isAudible(c))
        .map(cue => ({ cue, original: mediaByClipId.get(cue.linkedClipId!) }));
    const video = e.clips.filter((c) => tracks.get(c.trackId)?.kind === "video" && !tracks.get(c.trackId)!.muted);
    const mainTrack = e.tracks.find((t) => t.kind === "video");
    const main = video.filter((c) => c.trackId === mainTrack?.id).sort((a, b) => a.start - b.start);
    const overlays = video.filter((c) => c.trackId !== mainTrack?.id).sort((a, b) => a.start - b.start);
    if (!main.length) throw new Error("the timeline has no video clips");

    // ---- inputs
    const inputs: string[][] = [];
    const info: { hasAudio: boolean; image: boolean; width: number | null; height: number | null; depth?: { input: number; width: number; height: number } }[] = [];
    const preparedMedia = new Map<string, { file: string; probe: NonNullable<Awaited<ReturnType<typeof probeFile>>> }>();
    let lut = 0;
    const prepareMedia = async (m: Row, needVideoRange = false) => {
        // ACT: 同次导出重复片段复用文件与探测，仍为每段建立独立输入以保留裁切、变速和音画滤镜。
        const key = JSON.stringify([m.id, m.storageKey, m.mime]);
        let prepared = preparedMedia.get(key);
        if (!prepared) {
            const file = join(dir, `in${preparedMedia.size}.${ext(m.mime)}`);
            const bytes = await storage.get(m.storageKey);
            if (bytes.length !== m.size || (m.hash && sha256(bytes) !== m.hash)) throw conflict("导出源素材的内容与存储记录不一致", "stale_media");
            writeFileSync(file, bytes);
            const probe = await probeFile(file, signal, needVideoRange, m.mime.startsWith("image/"));
            if (!probe) throw new Error(`media ${m.id} could not be read by ffprobe (${m.mime})`);
            prepared = { file, probe };
            preparedMedia.set(key, prepared);
        }
        return prepared;
    };
    const addInput = async (c: EClip, needVideoOnly = false) => {
        const { source: r, shot: sh, media: m, depthMap } = sources.get(c)!;
        if (!m) throw new Error(`clip for ${sh ? `shot #${sh.ord + 1}` : `"${c.label || c.id}"`} is not an approved video Take (${r.kind}); render needs real video for every shot`);
        const isVideo = r.mime?.startsWith("video/"), isImage = r.mime?.startsWith("image/") && c.type === "media";
        if (!isVideo && !isImage && !(needVideoOnly === false && r.mime?.startsWith("audio/")))
            throw new Error(`clip for ${sh ? `shot #${sh.ord + 1}` : `"${c.label || c.id}"`} is not an approved video Take (${r.kind}, ${r.mime ?? "no media"}); render needs real video for every shot`);
        const { file, probe: p } = await prepareMedia(m, needVideoOnly && !!isVideo);
        if (needVideoOnly && isVideo) {
            if (!p.hasVideo) throw new Error(`media ${m.id} has no video stream`);
            const range = p.videoRange, out = c.in + c.duration * c.speed, tolerance = c.speed / e.fps + 0.001;
            if (!range || c.in >= range.end || out <= range.start || c.in < range.start - tolerance || out > range.end + tolerance)
                throw bad(`片段「${c.label || c.id}」所选入点或出点超出可用视频帧；请缩短裁切区间或替换素材`);
        }
        if (isVideo && p.hasAudio && (!needVideoOnly || !c.audioDetached) && isAudible(c) && dubbed.some(({ cue, original }) =>
            (needVideoOnly || original?.id === m.id || (m.hash && original?.hash === m.hash)) && cue.start < r3(end(c)) && r3(end(cue)) > c.start)) {
            throw bad("画面原音轨与后配对白同时启用，会重复发声；请先处理原音轨后再导出");
        }
        if (!width && c.id === main[0].id) {
            if (!p.width || !p.height) throw bad("无法读取主轨素材尺寸，请指定导出宽高");
            // ACT: 尚无项目画布尺寸时沿用首个主轨素材，偶数向上补齐以兼容 yuv420p。
            width = Math.ceil(p.width / 2) * 2;
            height = Math.ceil(p.height / 2) * 2;
            renderOptionsSchema.parse({ width, height });
        }
        const index = inputs.length;
        inputs.push(isImage && !c.stillPan ? ["-loop", "1", "-framerate", String(e.fps), "-t", String(c.duration), "-i", file] : ["-i", file]);
        info[index] = { hasAudio: p.hasAudio, image: !!isImage, width: p.width, height: p.height };
        if (depthMap) {
            const { file, probe } = await prepareMedia(depthMap);
            if (!probe.width || !probe.height) throw bad("无法读取深度图尺寸");
            info[index].depth = { input: inputs.length, width: probe.width, height: probe.height };
            inputs.push(["-i", file]);
        }
        return index;
    };
    const lutFor = (cube?: string) => { if (!cube) return undefined; const f = join(dir, `lut${lut++}.cube`); writeFileSync(f, cube); return f; };

    const g: string[] = [];
    const fps = e.fps;
    const clipChain = (c: EClip, k: number, extra: string, startShift = false) => {
        const sp = c.speed, inn = c.in, out = c.in + c.duration * sp;
        // 保留覆盖入点的上一帧；低帧率素材的入、出点可能落在同一帧的显示区间内。
        const head = info[k].image ? `[${k}:v]` : `[${k}:V:0]trim=end=${r3(out)},`;
        const frames = Math.round(end(c) * fps) - Math.round(c.start * fps);
        if (c.stillPan) {
            const source = info[k];
            if (!source.width || !source.height) throw bad("无法读取横移图片尺寸");
            const frameStart = Math.round(c.start * fps) / fps;
            const filter = stillPanGraph({ direction: c.stillPan.direction, sourceWidth: source.width, sourceHeight: source.height,
                width, height, frames, fps, offset: inn - c.stillPan.sourceIn + (frameStart - c.start) * sp, duration: c.stillPan.sourceDuration, speed: sp }, k, source.depth);
            return `${filter},pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black${startShift ? `,setpts=PTS+${r3(c.start)}/TB` : ""}${extra ? "," + extra : ""}`;
        }
        // 量化两端各自的绝对帧位，补齐边界不足的一帧，避免连续剪辑逐镜漂移。
        return `${head}settb=AVTB,setpts=(PTS-${info[k].image ? "STARTPTS" : `${r3(inn)}/TB`})/${sp},fps=${fps}:start_time=0,tpad=stop_mode=clone:stop=2,trim=end_frame=${frames}${startShift ? `,setpts=PTS+${r3(c.start)}/TB` : ""},scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=yuv420p${extra ? "," + extra : ""}`;
    };

    // ---- V1 layout: black gaps, cuts (concat), dissolves (xfade), dip-to-black (fades)
    type Seg = { label: string; dur: number; dissolve: number };
    const segs: Seg[] = [];
    let pos = 0;
    const audioItems: { k: number; c: EClip; track: string; role: string; embedded: boolean }[] = [];
    for (const [i, c] of main.entries()) {
        const k = await addInput(c, true);
        const sh = sources.get(c)!.shot;
        const gr = sh?.grade && !isNeutral(sh.grade) ? gradeFilters(sh.grade, lutFor(sh.grade.lutCube)) : "";
        const next = main[i + 1], dipOut = next?.transition.type === "fade_black" ? next.transition.duration / 2 : 0;
        const dipIn = c.transition.type === "fade_black" && i > 0 ? c.transition.duration / 2 : 0;
        const fades = [dipIn ? `fade=t=in:st=0:d=${r3(dipIn)}` : "", dipOut ? `fade=t=out:st=${r3(c.duration - dipOut)}:d=${r3(dipOut)}` : ""].filter(Boolean).join(",");
        const label = `v${i}`;
        g.push(`${clipChain(c, k, [gr, gr ? "format=yuv420p" : "", fades].filter(Boolean).join(","))}[${label}]`);
        const overlap = i > 0 ? Math.max(0, pos - c.start) : 0;
        if (c.start > pos + 0.002) { const gl = `gap${i}`; g.push(`color=c=black:s=${width}x${height}:r=${fps}:d=${r3(c.start - pos)},format=yuv420p,setsar=1,settb=AVTB[${gl}]`); segs.push({ label: gl, dur: c.start - pos, dissolve: 0 }); pos = c.start; }
        segs.push({ label, dur: c.duration, dissolve: overlap > 0.002 && c.transition.type === "dissolve" ? Math.min(overlap, c.transition.duration) : 0 });
        pos = end(c);
        if (info[k].hasAudio && !c.audioDetached && isAudible(c)) audioItems.push({ k, c, track: c.trackId, role: "dialogue", embedded: true });
    }
    let cur = segs[0].label, curLen = segs[0].dur;
    for (const [i, sg] of segs.slice(1).entries()) {
        const o = `m${i}`;
        if (sg.dissolve > 0) { g.push(`[${cur}][${sg.label}]xfade=transition=fade:duration=${r3(sg.dissolve)}:offset=${r3(curLen - sg.dissolve)}[${o}]`); curLen += sg.dur - sg.dissolve; }
        else { g.push(`[${cur}][${sg.label}]concat=n=2:v=1:a=0[${o}]`); curLen += sg.dur; }
        cur = o;
    }
    let total = Math.max(curLen, ...e.clips.filter((c) => tracks.get(c.trackId)?.kind === "audio" && !tracks.get(c.trackId)!.muted).map(end));
    total = r3(Math.max(total, ...overlays.map(end), 0.1));
    if (total > curLen) { g.push(`[${cur}]tpad=stop_mode=clone:stop_duration=${r3(total - curLen)}[extendedVideo]`); cur = "extendedVideo"; }
    if (previewWindow && (!Number.isFinite(previewWindow.start) || !Number.isFinite(previewWindow.end) || previewWindow.start < 0 || previewWindow.end <= previewWindow.start || previewWindow.end > total + 0.001)) throw bad("接缝预览区间无效");
    // ---- overlay video tracks
    for (const [i, c] of overlays.entries()) {
        const k = await addInput(c, true);
        g.push(`${clipChain(c, k, "", true)}[ov${i}]`);
        g.push(`[${cur}][ov${i}]overlay=enable='between(t,${r3(c.start)},${r3(end(c))})':eof_action=pass[o${i}]`);
        cur = `o${i}`;
        if (info[k].hasAudio && !c.audioDetached && isAudible(c)) audioItems.push({ k, c, track: c.trackId, role: "dialogue", embedded: true });
    }
    // ---- sequence grade + optional burned subtitles
    const post: string[] = [];
    if (e.grade && !isNeutral(e.grade)) post.push(gradeFilters(e.grade, lutFor(e.grade.lutCube)), "format=yuv420p");
    const subs = main.map((c) => ({ c, sh: sources.get(c)!.shot })).filter((x) => x.sh?.subtitle);
    const srt = subs.map((x, i) => { const t = (n: number) => new Date(Math.round(n * 1000)).toISOString().slice(11, 23).replace(".", ","); return `${i + 1}\n${t(x.c.start)} --> ${t(end(x.c))}\n${x.sh!.subtitle}\n`; }).join("\n");
    if (opts.burnSubtitles && srt) {
        const filters = await runCmd("ffmpeg", ["-hide_banner", "-filters"], signal);
        if (!/\bsubtitles\b/.test(filters.out)) throw new Error("burn-in subtitles need an ffmpeg build with libass; use soft subtitles instead");
        const sf = join(dir, "burn.srt"); writeFileSync(sf, srt);
        post.push(`subtitles='${esc(sf)}'`);
    }
    g.push(`[${cur}]${post.length ? post.join(",") : "null"}[vout]`);

    // ---- audio: every audio clip + embedded audio of video clips, mixed per role bus
    for (const c of e.clips) {
        const tk = tracks.get(c.trackId)!;
        if (tk.kind !== "audio" || !isAudible(c)) continue;
        const k = await addInput(c, false);
        if (!info[k].hasAudio) throw new Error(`audio clip "${c.label || c.id}" has no audio stream`);
        audioItems.push({ k, c, track: c.trackId, role: tk.role ?? "sfx", embedded: false });
    }
    const buses = new Map<string, string[]>();
    audioItems.forEach((a, i) => {
        const tk = tracks.get(a.track)!, c = a.c;
        const gain = c.gainDb + tk.gainDb, sp = c.speed, ms = Math.max(0, Math.round(c.start * 1000));
        const out = c.in + c.duration * sp;
        // FFmpeg 可能不给 adelay 补入的首批静音帧分配 PTS。按已含留白的采样数定时，后续混音才能保留片段入点。
        const delay = ms ? `adelay=${ms}|${ms},asetpts=N/SR/TB` : "";
        // 先按原时轴补齐音频帧空档再裁切。默认 100ms 门槛会使短缺口后的声音整体提前。
        const f = ["aresample=async=1:first_pts=0:min_hard_comp=0.001", `atrim=start=${r3(c.in)}:end=${r3(out)}`, "asetpts=PTS-STARTPTS", ...atempo(sp), "aformat=sample_rates=48000:channel_layouts=stereo", gain ? `volume=${gain}dB` : "", c.fadeIn > 0 ? `afade=t=in:st=0:d=${r3(c.fadeIn)}` : "", c.fadeOut > 0 ? `afade=t=out:st=${r3(Math.max(0, c.duration - c.fadeOut))}:d=${r3(c.fadeOut)}` : "", delay].filter(Boolean).join(",");
        g.push(`[${a.k}:a]${f}[a${i}]`);
        buses.set(a.role, [...(buses.get(a.role) ?? []), `a${i}`]);
    });
    let hasAudio = false;
    if (audioItems.length) {
        hasAudio = true;
        const bus = new Map<string, string>();
        for (const [role, ls] of buses) {
            const name = `bus_${role}`;
            g.push(ls.length > 1 ? `${ls.map((x) => `[${x}]`).join("")}amix=inputs=${ls.length}:normalize=0:duration=longest[${name}]` : `[${ls[0]}]anull[${name}]`);
            bus.set(role, name);
        }
        if (e.duck && bus.has(e.duck.underRole) && [...bus.keys()].some((r) => r !== e.duck!.underRole)) {
            // sidechain ducking: every other bus is compressed whenever the key bus (e.g. dialogue) is present
            const keyBus = bus.get(e.duck.underRole)!;
            const others = [...bus.keys()].filter((r) => r !== e.duck!.underRole);
            const ratio = Math.max(2, Math.min(20, Math.round(Math.abs(e.duck.amountDb) / 1.5)));
            // 侧链结束会截短被压低的音轨；只把控制信号补静音至片尾，保留各可听轨的实际长度。
            g.push(`[${keyBus}]asplit=2[${keyBus}_mix][duckKey]`,
                `[duckKey]apad=whole_dur=${total},asplit=${others.length}${others.map((_, i) => `[${keyBus}_k${i}]`).join("")}`);
            bus.set(e.duck.underRole, `${keyBus}_mix`);
            others.forEach((r, i) => { const n = `${bus.get(r)}_duck`; g.push(`[${bus.get(r)}][${keyBus}_k${i}]sidechaincompress=threshold=0.04:ratio=${ratio}:attack=20:release=350:makeup=1[${n}]`); bus.set(r, n); });
        }
        const names = [...bus.values()];
        const norm = opts.normalizeAudio !== false ? `,loudnorm=I=${opts.targetLufs ?? -16}:TP=-1.5:LRA=11` : "";
        g.push(`${names.map((n) => `[${n}]`).join("")}amix=inputs=${names.length}:normalize=0:duration=longest,atrim=0:${total},asetpts=PTS-STARTPTS${norm},aformat=sample_rates=48000:channel_layouts=stereo[aout]`);
    }

    const args = ["-y", "-hide_banner", "-loglevel", "error", ...inputs.flat()];
    if (srt && !opts.burnSubtitles && !previewWindow) { writeFileSync(join(dir, "soft.srt"), srt); args.push("-i", join(dir, "soft.srt")); }
    args.push("-filter_complex", g.join(";"), "-map", "[vout]"); // inline: -filter_complex_script was removed in ffmpeg 7
    if (hasAudio) args.push("-map", "[aout]");
    if (srt && !opts.burnSubtitles && !previewWindow) args.push("-map", `${inputs.length}:0`, "-c:s", "mov_text");
    args.push("-c:v", "libx264", "-crf", "20", "-preset", "veryfast", "-pix_fmt", "yuv420p", ...(hasAudio ? ["-c:a", "aac", "-b:a", "192k"] : []), ...(previewWindow ? ["-ss", String(previewWindow.start)] : []), "-t", String(previewWindow ? previewWindow.end - previewWindow.start : total), "-movflags", "+faststart", join(dir, "out.mp4"));
    const r = await runCmd("ffmpeg", args, signal);
    if (r.code !== 0) throw new Error(`ffmpeg failed: ${r.err.trim().split("\n").slice(-3).join(" | ").slice(-500)}`);
    return { file: join(dir, "out.mp4"), duration: previewWindow ? previewWindow.end - previewWindow.start : total };
}

/** Integrated loudness / true peak / LRA of the most recent successful render (EBU R128 via loudnorm analysis). */
export async function audioReport(s: Scope, sequenceId: string) {
    const render = s.list("renders", { sequenceId }, "created_at DESC").find((r: any) => r.status === "SUCCEEDED" && r.mediaId) as any;
    if (!render) throw conflict("render the sequence first", "no_render");
    const m = s.get("media", render.mediaId);
    if (!m) throw conflict("render media is gone", "no_render");
    const dir = mkdtempSync(join(tmpdir(), "milimili-rep-"));
    try {
        const f = join(dir, "r.mp4");
        writeFileSync(f, await storage.get(m.storageKey));
        const p = await probeFile(f);
        if (!p?.hasAudio) throw conflict("the render has no audio track", "no_audio");
        const r = await runCmd("ffmpeg", ["-hide_banner", "-nostats", "-i", f, "-vn", "-af", "loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json", "-f", "null", "-"]);
        const i = r.err.lastIndexOf("{"), k = r.err.lastIndexOf("}");
        if (i < 0 || k < i) throw bad("loudness analysis failed");
        const j = JSON.parse(r.err.slice(i, k + 1));
        return { renderId: render.id, integratedLufs: Number(j.input_i), truePeakDb: Number(j.input_tp), lra: Number(j.input_lra), thresholdDb: Number(j.input_thresh), duration: p.duration };
    } finally { rmSync(dir, { recursive: true, force: true }); }
}
void now;
