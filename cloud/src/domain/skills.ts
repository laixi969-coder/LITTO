import { NARRATIVE_FUNCTIONS } from "./schema.ts";
import type { ShotInput } from "./schema.ts";
import { videoMotionTiming } from "@toonflow/tool-media-generation/runtime";

/**
 * Skills output STRUCTURED specs (never just a long prompt). They are deterministic, rule-based experts;
 * an LLM can be layered on top later because the contract (input → spec) does not change.
 */

export type AssetLite = { id: string; name: string; type: string };
export type ShotDraft = {
    title: string; sceneName: string; narrativeFunction: (typeof NARRATIVE_FUNCTIONS)[number]; assetIds: string[]; action: string;
    performance: { emotion: string; intensity: number; eyeline: string; gesture: string; timing: string };
    blocking: { foreground: string; midground: string; background: string };
    camera: { shotSize: string; position: string; height: string; angle: string; lensMm: number; focus: string; depth: string; motion: string; motivation: string; side: "A" | "B" | "none"; screenDirection: "left" | "right" | "none" };
    lighting: { motivatedLight: string; key: string; fill: string; negativeFill: string; practicals: string[]; exposure: string; keyDirection: "left" | "right" | "front" | "back" | "top" | "none"; timeOfDay: string; colorTemp: string };
    intendedStateDelta: Record<string, any>; duration: number; sceneIndex: number; subtitle?: string;
    sourceDialogue?: { speakerId: string; text: string };
    creativeBrief?: ShotInput["creativeBrief"];
    interactions?: ShotInput["interactions"];
    techniques?: ShotInput["techniques"];
    source?: ShotInput["source"];
    visibleAssetIds?: string[];
    initiallyHiddenAssetIds?: string[];
    continuity?: ShotInput["continuity"];
    continuityFromIndex?: number;
};

const HEADING = /^\s*((?:INT|EXT|I\/E)[./ ].*|内景.*|外景.*|场景.*|SCENE\b.*)$/i;
const NIGHT = /(night|夜|dusk|黄昏|midnight)/i;
const REVEAL = /(finds?|notices?|discovers?|reveals?|opens?|sees?|spots?|发现|看到|注意到|打开|露出|出现|拿出|掏出)/i;
const CONTRAST = /(but|suddenly|however|instead|然而|突然|可是|但是|却)/i;
const PICKUP = /(picks? up|grabs?|takes?|holds?|拿起|抓起|握住|拿着|带走)/i;
const DROP = /(puts? down|drops?|sets? down|throws?|放下|丢下|扔|摔)/i;
const EMOTION: [RegExp, string, number][] = [
    [/(angry|furious|rage|怒|愤)/i, "anger", 0.85], [/(afraid|terrified|fear|panic|怕|惊恐|恐惧)/i, "fear", 0.8],
    [/(cry|tears|sad|grief|哭|泪|悲)/i, "sadness", 0.7], [/(smile|laugh|happy|joy|笑|开心|喜)/i, "joy", 0.6],
    [/(stare|quiet|silent|still|沉默|凝视|静)/i, "restraint", 0.35],
];

const split = (t: string) => t.split(/(?<=[.!?。！？])\s*/).map((x) => x.trim()).filter(Boolean);

/** Storyboard Director: Script → Sequence → Shots by narrative function (never by full stop). */
export function storyboardDirector(script: string, assets: AssetLite[], opts: { minShots?: number } = {}): ShotDraft[] {
    // ACT: 规则草稿只覆盖原文节拍；镜数是审阅约束，不用重复插镜填配额。
    void opts;
    type Beat = { text: string; speaker?: string; words?: string; attribution?: string; scene: number; sceneName: string };
    const beats: Beat[] = [];
    let scene = -1, sceneName = "Scene 1";
    const actors = assets.filter(asset => asset.type === "Character").sort((a, b) => b.name.length - a.name.length);
    function addAction(text: string) {
        let cur: string[] = [];
        for (const sent of split(text)) {
            const pivot = cur.length && (REVEAL.test(sent) || CONTRAST.test(sent) || PICKUP.test(sent) || DROP.test(sent));
            if (pivot) { beats.push({ text: cur.join(" "), scene, sceneName }); cur = []; }
            cur.push(sent);
        }
        if (cur.length) beats.push({ text: cur.join(" "), scene, sceneName });
    }
    for (const raw of script.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        if (HEADING.test(line)) { scene++; sceneName = line.replace(/^场景[:：]?/, "").trim(); continue; }
        if (scene < 0) scene = 0;
        let cursor = 0;
        for (const quote of line.matchAll(/[:：]?\s*(?:“([^”]+)”|「([^」]+)」|"([^"]+)")/gu)) {
            const lead = line.slice(cursor, quote.index).trimEnd();
            const clause = /[^。！？!?；;，,]*$/u.exec(lead)![0].trim();
            const actor = actors.find(item => clause.startsWith(item.name));
            // ACT: 只认有明确说话人和引语标记的句子。听到的词、牌面文字及归属不明的引号留在动作原文中。
            if (!actor || !(clause === actor.name && /^\s*[:：]/u.test(quote[0]) || /(?:说|说着|说道|问|问道|答|答道|回答|喊|喊道|开口道|道)$/u.test(clause))) continue;
            const gesture = clause.slice(actor.name.length);
            if (actors.some(other => other.id !== actor.id && gesture.includes(other.name) && !/(?:对|向|朝|跟|冲)(?:着)?\s*$/u.test(gesture.slice(0, gesture.indexOf(other.name))))) continue;
            addAction(lead.slice(0, lead.lastIndexOf(clause)));
            beats.push({ text: clause + quote[0], attribution: clause, speaker: actor.name, words: quote[1] ?? quote[2] ?? quote[3], scene, sceneName });
            cursor = quote.index + quote[0].length;
        }
        if (cursor) { addAction(line.slice(cursor).replace(/^[。！？.!?，,；;]+/u, "")); continue; }
        const dlg = line.match(/^([A-Z][A-Z .'\-]{1,24}|[一-龥]{1,6})\s*[:：]\s*(.+)$/);
        if (dlg) beats.push({ text: dlg[2], speaker: dlg[1].trim(), words: dlg[2], scene, sceneName });
        else addAction(line);
    }
    const named = (text: string) => assets.filter(asset => {
        const mentions = text.toLowerCase().split(asset.name.toLowerCase()).slice(1);
        return mentions.some(rest => asset.type !== "Character" || !/^\s*(?:全程|始终|一直)?(?:没有|并未|并不|未|不)(?:出镜|出场|入镜|露面|在场)/u.test(rest));
    });
    const shots: ShotDraft[] = [];
    let lastScene = -1, prevSpeaker: string | undefined;
    const speakers = new Map<string, "left" | "right" | "none">();
    const envOf = (sc: number) => shots.find((s) => s.sceneIndex === sc)?.assetIds.filter((id) => assets.find((a) => a.id === id)?.type === "Environment") ?? [];

    for (const b of beats) {
        const found = named(b.words === undefined ? b.text : b.attribution ?? "");
        const chars = found.filter((a) => a.type === "Character");
        const isNewScene = b.scene !== lastScene;
        const envs = isNewScene ? assets.filter((a) => a.type === "Environment" && (b.sceneName.toLowerCase().includes(a.name.toLowerCase()) || b.text.toLowerCase().includes(a.name.toLowerCase()))) : [];
        const sceneEnv = isNewScene ? envs.map((e) => e.id) : envOf(b.scene);
        const night = NIGHT.test(b.sceneName);
        const light = { motivatedLight: night ? "practical lamp / moonlight" : "window daylight", key: night ? "low-key warm practical" : "soft window key", fill: night ? "subtle bounce" : "bounce fill", negativeFill: night ? "moderate" : "light", practicals: night ? ["table lamp"] : [], exposure: night ? "low-key, faces readable, protect highlights" : "normal, protect window highlights", keyDirection: "none" as const, timeOfDay: night ? "night" : "day", colorTemp: night ? "3200K" : "5600K" };
        const emo = EMOTION.find(([re]) => re.test(b.text));
        const base = (fn: ShotDraft["narrativeFunction"], size: string, lens: number, title: string, extra: Partial<ShotDraft> = {}): ShotDraft => ({
            title, sceneName: b.sceneName, narrativeFunction: fn, assetIds: [...new Set([...sceneEnv, ...found.map((a) => a.id)])], action: b.text,
            performance: { emotion: emo?.[1] ?? "neutral", intensity: emo?.[2] ?? 0.4, eyeline: "", gesture: "", timing: "" },
            blocking: { foreground: "", midground: chars[0]?.name ?? "", background: sceneEnv.length ? assets.find((a) => a.id === sceneEnv[0])?.name ?? "" : "" },
            camera: { shotSize: size, position: "", height: "eye level", angle: "neutral", lensMm: lens, focus: "", depth: size === "WS" ? "deep" : "shallow", motion: "static", motivation: "", side: "A", screenDirection: "none" },
            lighting: light, intendedStateDelta: {}, duration: 4, sceneIndex: b.scene, ...extra,
        });
        const delta: Record<string, any> = {};
        const props = found.filter(asset => ["Prop", "Product", "Vehicle"].includes(asset.type));
        if (props.length === 1 && b.words === undefined) {
            if (PICKUP.test(b.text) && chars.length === 1) delta.props = { [props[0].id]: { heldBy: chars[0].id, present: true } };
            else if (DROP.test(b.text)) delta.props = { [props[0].id]: { heldBy: null, present: true } };
        }
        if (emo && chars[0]) delta.emotional = { [chars[0].id]: { emotion: emo[1], intensity: emo[2] } };

        if (isNewScene) {
            lastScene = b.scene;
            speakers.clear();
            prevSpeaker = undefined;
        }

        if (b.words !== undefined) {
            const speaker = assets.find((a) => a.type === "Character" && a.name.toLowerCase() === b.speaker!.toLowerCase());
            const spk = speaker ? [speaker.id] : [];
            const turn = prevSpeaker && prevSpeaker !== b.speaker;
            if (!speakers.has(b.speaker!)) speakers.set(b.speaker!, speakers.size === 0 ? "right" : speakers.size === 1 ? "left" : "none");
            const dir = speakers.get(b.speaker!)!;
            // Shot–reverse-shot: same side of the axis, opposite eyelines.
            shots.push(base(turn ? "Reaction" : "Rhythm", "MCU", 50, `${b.speaker}: "${b.words.slice(0, 40)}"`, { assetIds: [...new Set([...sceneEnv, ...spk, ...found.map((a) => a.id)])], subtitle: b.words, duration: Math.max(4, Math.ceil(b.words.replace(/\s/g, "").length / 4 + 1)), performance: { emotion: emo?.[1] ?? "neutral", intensity: emo?.[2] ?? 0.45, eyeline: dir === "none" ? "待确认多人空间关系" : `screen ${dir} (proposed, verify blocking)`, gesture: "", timing: "on the line" }, camera: { shotSize: "MCU", position: "over-shoulder", height: "eye level", angle: "neutral", lensMm: 50, focus: speaker?.name ?? "", depth: "shallow", motion: "static", motivation: "", side: "A", screenDirection: dir } }));
            prevSpeaker = b.speaker;
            if (speaker) shots[shots.length - 1].sourceDialogue = { speakerId: speaker.id, text: b.words };
            continue;
        }

        let fn: ShotDraft["narrativeFunction"] = isNewScene ? "Establish" : "Rhythm";
        if (REVEAL.test(b.text)) fn = "Reveal";
        else if (CONTRAST.test(b.text)) fn = "Contrast";
        else if (shots.length && shots[shots.length - 1].action && PICKUP.test(b.text) && PICKUP.test(shots[shots.length - 1].action)) fn = "Match";
        const size = fn === "Reveal" ? "CU" : fn === "Contrast" ? "MS" : "MWS";
        const lens = fn === "Reveal" ? 85 : fn === "Contrast" ? 35 : 35;
        const motion = "static"; // 运镜由导演根据具体目的设计，不按关键词自动添加。
        shots.push(base(fn, size, lens, `${b.sceneName} — ${fn.toLowerCase()}: ${b.text.slice(0, 36)}`, { intendedStateDelta: delta, camera: { shotSize: size, position: "", height: "eye level", angle: fn === "Contrast" ? "slightly low" : "neutral", lensMm: lens, focus: chars[0]?.name ?? found[0]?.name ?? "", depth: size === "CU" ? "shallow" : "medium", motion, motivation: "", side: "A", screenDirection: "none" } }));
    }
    return shots;
}

export function assetDirector(type: string, name: string, description = "") {
    const common = { forbiddenChanges: ["identity / defining silhouette", "approved colours"], allowedVariations: ["natural lighting response", "material response consistent with the specified condition"] };
    const t: Record<string, any> = {
        Character: { views: ["front 0° full body", "strict right side 90° full body", "back 180° full body"], invariants: [`${name}: face geometry and proportions`, "hairline and hair style", "skin tone and age cues", "hands and distinctive marks", "natural age-appropriate torso and leg proportions; no limb compression to fit the frame"], allowedVariations: ["micro-expressions", "natural hair strands"], forbiddenChanges: ["face geometry", "body proportions", "age", "distinctive marks"] },
        Wardrobe: { views: ["front", "back", "fabric macro"], invariants: ["cut / silhouette", "fabric and weave", "colour", "closure details and trim"], allowedVariations: ["natural creasing", "movement of cloth"], forbiddenChanges: ["colour", "silhouette", "logos / trim"] },
        Environment: { views: ["master wide", "reverse wide", "detail of key set dressing"], invariants: ["spatial topology (door/window positions)", "furniture relationships", "materials", "practical light positions"], allowedVariations: ["source-motivated light response"], forbiddenChanges: ["room layout", "window / door placement"] },
        Prop: { views: ["front", "side", "top", "scale reference in hand"], invariants: ["geometry and real-world size", "material", "distinctive details and specified condition"], allowedVariations: ["reflections", "light falloff"], forbiddenChanges: ["shape", "size", "markings"] },
        Product: { views: ["front", "side", "top", "label macro"], invariants: ["geometry and real-world size", "logo and label", "material / finish"], allowedVariations: ["reflections"], forbiddenChanges: ["logo", "proportions", "colourway"] },
        Vehicle: { views: ["front 3/4", "side", "rear 3/4", "interior"], invariants: ["body geometry", "colour / livery", "specified surface condition"], allowedVariations: ["reflections"], forbiddenChanges: ["body shape", "livery"] },
    };
    const x = t[type] ?? { views: ["front"], invariants: [`${name}: defining traits`], ...common };
    return { requiredViews: x.views, invariants: x.invariants, allowedVariations: x.allowedVariations ?? common.allowedVariations, forbiddenChanges: x.forbiddenChanges ?? common.forbiddenChanges, note: description ? `Based on: ${description}` : undefined };
}

export function visualDirector(notes: string) {
    const n = notes.toLowerCase();
    const has = (...w: string[]) => w.some((x) => n.includes(x));
    return {
        look: {
            contrast: has("high contrast", "noir", "harsh") ? "high" : has("flat", "soft") ? "low" : "medium",
            saturation: has("muted", "desaturated", "faded") ? "muted" : has("vivid", "saturated", "neon") ? "rich" : "natural",
            palette: has("teal") ? ["teal", "amber"] : has("noir") ? ["black", "cold white", "amber"] : [],
            grain: has("16mm", "film", "grain") ? "visible 16mm-like" : "fine", halation: has("film", "halation") ? "subtle red halation on highlights" : "",
            highlightRolloff: has("film") ? "long, filmic" : "gentle", blackLevel: has("lifted", "faded") ? "lifted" : "rich but not crushed",
        },
        materialLanguage: has("wood") ? "wood grain with the finish and condition specified by the story" : has("metal", "steel") ? "brushed metal, controlled speculars" : "mixed natural materials",
        motifs: [] as string[],
    };
}

export function cinematographer(fn: string, emotion: string, night: boolean) {
    const lens = { Establish: 24, Reveal: 85, Reaction: 85, Contrast: 35, Transition: 28, Match: 50, Rhythm: 50 }[fn] ?? 35;
    return {
        lensMm: lens,
        shotSize: { Establish: "WS", Reveal: "CU", Reaction: "CU", Contrast: "MS", Transition: "WS", Match: "MS", Rhythm: "MCU" }[fn] ?? "MS",
        lighting: { key: night ? "low-key practical" : "soft motivated window", negativeFill: emotion === "fear" || emotion === "anger" ? "heavy" : "light", exposure: night ? "protect highlights, keep faces readable" : "normal" },
        status: "draftSuggestion",
        exposureNote: "Choose exposure for the actual subject and motivated sources; noise is optional, never a realism requirement.",
        opticalBehavior: "Confirm framing, sensor size, distance and depth together; lens breathing only if specified and appropriate to a focus pull.",
    };
}

export function motionDirector(action: string, duration: number) {
    return {
        status: "draftSuggestion",
        anticipation: "Only show preparation required by this action; a glance or a still product needs no wind-up.",
        centerOfMass: "For locomotion or load bearing, verify support and weight transfer; do not prescribe hips-leading for every action.",
        contact: "Feet and hands make believable contact with surfaces (no floating, no sliding).",
        inertia: "Accelerate and decelerate; objects keep momentum after the hand releases them.",
        secondaryMotion: "Only visible flexible materials respond to actual forces; no automatic wind or hair motion.",
        cameraInertia: "Choose locked, smooth or handheld movement from narrative intent; a tripod may remain completely still.",
        timing: `${duration}s available, not a target to fill: budget actual action and dialogue lengths, justify each pause. ${videoMotionTiming}`,
        action,
    };
}
