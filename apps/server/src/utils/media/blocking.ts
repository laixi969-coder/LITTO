import { createHash } from "node:crypto";
import { mkdir, readFile, unlink, withFileAccess, writeAtomic } from "@toonflow/file";
import { blockingScopeSchema, type BlockingScope } from "@toonflow/tools-scaffold/runtime";
import { dirname, join } from "node:path";
import { z } from "zod";
import { lockWorkspaceFiles, resolveWorkspacePath, writeWorkspaceFile } from "@/utils/workspace/files";

/** 米制俯视坐标以左上角为原点，人物朝向从右方顺时针量角。 */
const personSchema = z.strictObject({
  name: z.string().trim().min(1).max(40),
  x: z.number().min(0).max(1000),
  y: z.number().min(0).max(1000),
  faceTo: z.string().trim().max(40).optional(),
  facing: z.number().min(-360).max(360).optional(),
  note: z.string().max(200).optional(),
});

const cameraSchema = z.strictObject({
  id: z.string().trim().min(1).max(128),
  x: z.number().min(-10).max(1000),
  y: z.number().min(-10).max(1000),
  target: z.union([z.string().trim().min(1).max(40), z.tuple([z.number(), z.number()])]),
  shotSize: z.string().trim().max(20).optional(),
  foreground: z.string().trim().max(40).optional(),
  note: z.string().max(200).optional(),
});

export const blockingRequestSchema = z.object({
  blockingScope: blockingScopeSchema.optional(),
  scene: z.strictObject({
    name: z.string().trim().min(1).max(60),
    width: z.number().positive().max(200),
    depth: z.number().positive().max(200),
    people: z.array(personSchema).min(2).max(40),
    cameras: z.array(cameraSchema).min(1).max(40),
    axis: z.tuple([z.string().trim().min(1).max(40), z.string().trim().min(1).max(40)]).optional(),
    props: z.array(z.strictObject({
      label: z.string().trim().max(40),
      x: z.number(), y: z.number(),
      w: z.number().positive().max(100), h: z.number().positive().max(100),
      round: z.boolean().optional(),
    })).max(60).optional(),
  }),
  outputDirectory: z.string().trim().max(200).optional(),
  save: z.boolean().optional(),
});

export type BlockingScene = z.infer<typeof blockingRequestSchema>["scene"];
type BlockingCamera = BlockingScene["cameras"][number];

type ShotScene = { id?: string; sequenceId?: string; sceneId?: string | null; source?: { sceneId?: string; revisionId?: string } };
interface BlockingLookup {
  scope?: BlockingScope;
  legacyShotId?: string;
  onlyProjectScene?: () => boolean;
}

function blockingScopeForShot(shot: ShotScene) {
  const sceneId = shot.sceneId ?? shot.source?.sceneId;
  if (sceneId) return { sceneId, sequenceId: shot.sequenceId, revisionId: shot.source?.revisionId };
}

export function shotBlockingLookup(shot: ShotScene, projectShots: () => ShotScene[]): BlockingLookup {
  const scope = blockingScopeForShot(shot);
  const onlyProjectScene = () => {
    const key = boardKey({ blockingScope: scope });
    return !!scope && projectShots().every(item => boardKey({ blockingScope: blockingScopeForShot(item) }) === key);
  };
  return { scope, legacyShotId: shot.id, onlyProjectScene };
}

export interface AxisCheck {
  pair: [string, string];
  /** 每个机位在轴线的哪一侧：1 与 -1 互为反侧，0 表示骑在线上 */
  sides: { id: string; side: number }[];
  /** 有没有机位跨到另一侧——跨侧就是跳轴，观众会以为两人换了位置 */
  crossing: boolean;
}

const scale = 56;
const pad = 40;

function pointOf(scene: BlockingScene, target: string | [number, number]): [number, number] {
  if (Array.isArray(target)) return target;
  const person = scene.people.find(item => item.name === target);
  if (!person) throw new Error(`机位看向的「${target}」不在这个场景的人物里`);
  return [person.x, person.y];
}

/** 叉积符号决定机位在轴线的哪一侧；这是判断跳轴的唯一依据。 */
function sideOf(axis: [[number, number], [number, number]], point: [number, number]) {
  const value = (axis[1][0] - axis[0][0]) * (point[1] - axis[0][1]) - (axis[1][1] - axis[0][1]) * (point[0] - axis[0][0]);
  if (Math.abs(value) < 0.05) return 0;
  return value > 0 ? 1 : -1;
}

export function checkAxis(scene: BlockingScene): AxisCheck {
  const pair = scene.axis ?? ([scene.people[0]?.name, scene.people[1]?.name] as [string, string]);
  const a = scene.people.find(item => item.name === pair[0]);
  const b = scene.people.find(item => item.name === pair[1]);
  if (!a || !b || (a.x === b.x && a.y === b.y)) throw Object.assign(new Error("轴线需要两个位置不同的人物"), { status: 400 });
  const axis: [[number, number], [number, number]] = [[a.x, a.y], [b.x, b.y]];
  const sides = scene.cameras.map(camera => ({ id: camera.id, side: sideOf(axis, [camera.x, camera.y]) }));
  const distinct = [...new Set(sides.map(item => item.side).filter(side => side !== 0))];
  return { pair, sides, crossing: distinct.length > 1 };
}

/** 从同一张走位板推导每个机位的人物站位、朝向视线与场内参照。 */
function describeCamera(scene: BlockingScene, camera: BlockingCamera, spatialOnly = false, excludedNames: string[] = []) {
  const target = pointOf(scene, camera.target);
  const targetName = typeof camera.target === "string" ? camera.target : "";
  const angle = Math.atan2(target[1] - camera.y, target[0] - camera.x);
  const forwardX = Math.cos(angle);
  const forwardY = Math.sin(angle);
  const tolerance = 1e-6;
  const isExcluded = (label: string) => excludedNames.some(name => name && (label === name || label.includes(name)));
  function project(point: { x: number; y: number }) {
    const dx = point.x - camera.x;
    const dy = point.y - camera.y;
    return { lateral: dy * forwardX - dx * forwardY, depth: dx * forwardX + dy * forwardY };
  }
  const screenSide = (lateral: number) => Math.abs(lateral) < tolerance ? "中线" : lateral < 0 ? "左侧" : "右侧";
  function facingText(person: BlockingScene["people"][number]) {
    let rad: number | null = null;
    if (person.faceTo) {
      const other = scene.people.find(item => item.name === person.faceTo);
      if (other) rad = Math.atan2(other.y - person.y, other.x - person.x);
    } else if (person.facing !== undefined) {
      rad = person.facing * Math.PI / 180;
    }
    if (rad === null) return "";
    const dirX = Math.cos(rad);
    const dirY = Math.sin(rad);
    const dirLateral = dirY * forwardX - dirX * forwardY;
    const dirDepth = dirX * forwardX + dirY * forwardY;
    const lateralDir = dirLateral < 0 ? "画面左侧" : "画面右侧";
    const orientation = Math.abs(dirLateral) < 0.35
      ? (dirDepth < 0 ? "正面朝向镜头" : "背对镜头")
      : dirDepth < -0.5
        ? `斜面向镜头偏${lateralDir}`
        : dirDepth > 0.5
          ? `斜背向镜头偏${lateralDir}`
          : `面向${lateralDir}`;
    const gaze = person.faceTo && !isExcluded(person.faceTo) ? `，视线看向${person.faceTo}` : "";
    return `${orientation}${gaze}`;
  }
  const visiblePeople = scene.people.filter(person => !isExcluded(person.name));
  const targetPerson = targetName ? visiblePeople.find(person => person.name === targetName) : undefined;
  const others = visiblePeople
    .filter(person => person.name !== targetName)
    .map(person => ({ person, name: person.name, ...project(person) }))
    .filter(person => person.depth > tolerance)
    .sort((left, right) => left.lateral - right.lateral);
  const parts = [`机位 ${camera.id}`];
  if (!spatialOnly && camera.shotSize) parts.push(`景别${camera.shotSize}`);
  if (targetPerson) {
    const face = facingText(targetPerson);
    parts.push(`${targetPerson.name}在画面中央${face ? `（${face}）` : ""}`);
  } else if (targetName && !isExcluded(targetName)) {
    parts.push(`${targetName}在画面中央`);
  }
  const foreground = others.find(item => item.name === camera.foreground);
  if (foreground) {
    const face = facingText(foreground.person);
    parts.push(`前景是${foreground.name}的肩，虚焦压在画面${screenSide(foreground.lateral)}${face ? `（${face}）` : ""}`);
  }
  const rest = others.filter(item => item.name !== camera.foreground);
  if (rest.length) {
    parts.push(rest.map(item => {
      const face = facingText(item.person);
      return `${item.name}在画面${screenSide(item.lateral)}${face ? `（${face}）` : ""}`;
    }).join("、"));
  }
  const anchors = (scene.props ?? []).filter(prop => prop.label.trim() && !isExcluded(prop.label.trim()))
    .map(prop => ({ label: prop.label.trim(), ...project(prop) }))
    .filter(prop => prop.depth > tolerance)
    .sort((a, b) => a.depth - b.depth);
  let landmarks = "";
  if (anchors.length) {
    // ACT: 平面坐标只能说明物件中心相对机位的位置。取近、远及偏轴参照，画幅和遮挡由实际取景决定。
    const sideAnchor = anchors.reduce((best, item) => Math.abs(item.lateral) > Math.abs(best.lateral) ? item : best);
    const selected = [...new Set([anchors[0]!, sideAnchor, anchors[anchors.length - 1]!])].sort((a, b) => a.depth - b.depth);
    const positions = selected.map(item => `${item.label}（${screenSide(item.lateral)}，纵深${Number(item.depth.toFixed(2))}米）`);
    landmarks = `场内参照由近及远为${positions.join("、")}，实际入画取决于取景与遮挡`;
    parts.push(landmarks);
  }
  if (!spatialOnly && camera.note) parts.push(camera.note);
  return { blocking: parts.join("；") + "。", landmarks };
}

export function blockingText(scene: BlockingScene, camera: BlockingCamera) {
  return describeCamera(scene, camera).blocking;
}

function escapeXml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function svgOf(scene: BlockingScene, axis: AxisCheck) {
  const width = scene.width * scale;
  const depth = scene.depth * scale;
  const totalW = width + pad * 2;
  const totalH = depth + pad * 2;
  const px = (x: number) => pad + x * scale;
  const py = (y: number) => pad + y * scale;
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}" font-family="-apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif">`);
  out.push(`<rect width="100%" height="100%" fill="#12141a"/>`);
  out.push(`<rect x="${pad}" y="${pad}" width="${width}" height="${depth}" fill="#1b1e26" stroke="#3a4050" stroke-width="1.5"/>`);
  // 一米一格，方便读距离
  for (let x = 1; x < scene.width; x += 1) out.push(`<line x1="${px(x)}" y1="${pad}" x2="${px(x)}" y2="${pad + depth}" stroke="#262b36" stroke-width="1"/>`);
  for (let y = 1; y < scene.depth; y += 1) out.push(`<line x1="${pad}" y1="${py(y)}" x2="${pad + width}" y2="${py(y)}" stroke="#262b36" stroke-width="1"/>`);
  for (const prop of scene.props ?? []) {
    const rect = prop.round
      ? `<ellipse cx="${px(prop.x)}" cy="${py(prop.y)}" rx="${prop.w * scale / 2}" ry="${prop.h * scale / 2}" fill="#232833" stroke="#4a5266"/>`
      : `<rect x="${px(prop.x - prop.w / 2)}" y="${py(prop.y - prop.h / 2)}" width="${prop.w * scale}" height="${prop.h * scale}" rx="3" fill="#232833" stroke="#4a5266"/>`;
    out.push(rect + `<text x="${px(prop.x)}" y="${py(prop.y) + 4}" fill="#8b93a7" font-size="11" text-anchor="middle">${escapeXml(prop.label)}</text>`);
  }
  const a = scene.people.find(item => item.name === axis.pair[0]);
  const b = scene.people.find(item => item.name === axis.pair[1]);
  if (a && b) {
    // 轴线用虚线穿过两人：机位必须全在同一侧，跨侧等于跳轴
    out.push(`<line x1="${px(a.x)}" y1="${py(a.y)}" x2="${px(b.x)}" y2="${py(b.y)}" stroke="${axis.crossing ? "#ff6b6b" : "#5a7cff"}" stroke-width="1.5" stroke-dasharray="6 5" opacity="0.8"/>`);
  }
  for (const camera of scene.cameras) {
    const [tx, ty] = pointOf(scene, camera.target);
    const angle = Math.atan2(ty - camera.y, tx - camera.x);
    const cx = px(camera.x);
    const cy = py(camera.y);
    const spread = 0.42;
    const reach = 46;
    const p1 = [cx + Math.cos(angle - spread) * reach, cy + Math.sin(angle - spread) * reach];
    const p2 = [cx + Math.cos(angle + spread) * reach, cy + Math.sin(angle + spread) * reach];
    out.push(`<line x1="${cx}" y1="${cy}" x2="${px(tx)}" y2="${py(ty)}" stroke="#ffb454" stroke-width="1" stroke-dasharray="4 4" opacity="0.55"/>`);
    out.push(`<polygon points="${cx},${cy} ${p1[0].toFixed(1)},${p1[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}" fill="#ffb454" opacity="0.9"/>`);
    out.push(`<text x="${cx}" y="${cy - 10}" fill="#ffb454" font-size="11" text-anchor="middle">${escapeXml(camera.id)}</text>`);
  }
  for (const person of scene.people) {
    const cx = px(person.x);
    const cy = py(person.y);
    let facing = person.facing ?? 0;
    if (person.faceTo) {
      const other = scene.people.find(item => item.name === person.faceTo);
      if (other) facing = Math.atan2(other.y - person.y, other.x - person.x) * 180 / Math.PI;
    }
    const rad = facing * Math.PI / 180;
    out.push(`<circle cx="${cx}" cy="${cy}" r="15" fill="#2d3444" stroke="#8fa4ff" stroke-width="1.5"/>`);
    out.push(`<line x1="${cx}" y1="${cy}" x2="${cx + Math.cos(rad) * 22}" y2="${cy + Math.sin(rad) * 22}" stroke="#8fa4ff" stroke-width="2"/>`);
    out.push(`<text x="${cx}" y="${cy + 34}" fill="#e6eaf5" font-size="12" text-anchor="middle">${escapeXml(person.name)}</text>`);
  }
  out.push(`<text x="${pad}" y="${pad - 14}" fill="#e6eaf5" font-size="14">${escapeXml(scene.name)}　俯视走位（一格一米）</text>`);
  if (axis.crossing) out.push(`<text x="${pad}" y="${totalH - 12}" fill="#ff6b6b" font-size="12">机位跨在轴线两侧：跳轴</text>`);
  out.push(`</svg>`);
  return out.join("\n");
}

/**
 * 场次走位板：一张俯视图 + 每镜的空间描述 + 跳轴判定。
 * 生成前先把人和机位摆定，关键帧才有依据；只靠提示词写「过肩」，模型每次给的左右都可能反。
 */
export async function buildBlocking(cwd: string, request: z.infer<typeof blockingRequestSchema>) {
  const scene = request.scene;
  const invalid = (message: string) => { throw Object.assign(new Error(message), { status: 400 }); };
  if (new Set(scene.people.map(person => person.name)).size !== scene.people.length) invalid("人物名称不能重复");
  if (new Set(scene.cameras.map(camera => camera.id)).size !== scene.cameras.length) invalid("机位编号不能重复");
  if (/[\\/]/.test(scene.name) || scene.name === "." || scene.name === "..") invalid("场次名称不能包含路径");
  for (const person of scene.people) {
    if (person.faceTo && !scene.people.some(other => other.name === person.faceTo)) invalid("人物朝向引用了不存在的人物");
  }
  for (const camera of scene.cameras) {
    if (typeof camera.target === "string" && !scene.people.some(person => person.name === camera.target)) invalid("机位目标不存在");
    if (camera.foreground && !scene.people.some(person => person.name === camera.foreground)) invalid("前景人物不存在");
    const target = pointOf(scene, camera.target);
    if (target[0] === camera.x && target[1] === camera.y) invalid("机位与目标重合，无法确定朝向");
  }
  const axis = checkAxis(scene);
  const cameras = scene.cameras.map(camera => ({
    id: camera.id,
    ...describeCamera(scene, camera, !!request.blockingScope),
    side: axis.sides.find(item => item.id === camera.id)?.side ?? 0,
  }));
  const outputDirectory = request.outputDirectory ?? "assets/blocking";
  let svg: string | null = null;
  let json: string | null = null;
  if (request.save !== false) {
    const key = boardKey({ scene, blockingScope: request.blockingScope });
    const filename = request.blockingScope ? createHash("sha256").update(key).digest("hex") : scene.name;
    svg = join(outputDirectory, `${filename}.svg`);
    const board = { scene, blockingScope: request.blockingScope, axis, cameras, svg, generated: new Date().toISOString() };
    json = "assets/blocking.json";
    const target = await resolveWorkspacePath(cwd, svg, true);
    const record = await resolveWorkspacePath(cwd, json, true);
    // 读改写排在同一业务队列，原子文件操作仍使用各自的路径锁。
    await withFileAccess([`${record.path}.lock`], "write", async () => {
      const release = lockWorkspaceFiles([target.path, record.path]);
      try {
        const others = (await readBoards(record.path)).filter(item => boardKey(item) !== key);
        // 顶层保留旧单场结构，旧调用方仍可读取刚保存的场次。
        const snapshot = others.length ? { ...board, otherScenes: others } : board;
        await mkdir(dirname(target.path), { recursive: true });
        await mkdir(dirname(record.path), { recursive: true });
        const priorSvg = await readFile(target.path).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        });
        await writeWorkspaceFile(target.path, svgOf(scene, axis));
        try { await writeWorkspaceFile(record.path, JSON.stringify(snapshot, null, 1)); }
        catch (error) {
          try {
            if (priorSvg === null) await unlink(target.path);
            else await writeAtomic(target.path, priorSvg);
          } catch (rollback) { throw new AggregateError([error, rollback], "走位板保存失败，俯视图回滚失败", { cause: error }); }
          throw error;
        }
      } finally { release(); }
    });
  }
  return {
    scene: scene.name,
    blockingScope: request.blockingScope,
    svg,
    json,
    axis,
    cameras,
    hint: axis.crossing
      ? "机位分在轴线两侧，剪起来观众会以为两人换了位置。把一侧机位挪到同一侧，或补一个换轴的过渡镜。"
      : "机位都在轴线同一侧，正反打可以对切。",
  };
}

export interface BlockingRecord {
  blockingScope?: BlockingScope;
  svg?: string;
  scene?: BlockingScene;
  axis?: AxisCheck;
  cameras?: { id: string; blocking: string; landmarks?: string; side: number }[];
  generated?: string;
}

function boardKey(board: Pick<BlockingRecord, "blockingScope" | "scene">) {
  const scope = board.blockingScope;
  return JSON.stringify(scope ? [scope.sequenceId, scope.revisionId, scope.sceneId] : [board.scene?.name]);
}

async function readBoards(path: string): Promise<BlockingRecord[]> {
  const content = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (content === null) return [];
  const { otherScenes = [], ...latest } = JSON.parse(content);
  if (!Array.isArray(otherScenes) || ![latest, ...otherScenes].every(board => Array.isArray(board?.cameras))) throw new Error("走位板记录无效，请检查 assets/blocking.json");
  return [latest, ...otherScenes];
}

function cameraForId(board: BlockingRecord, id: string) {
  return board.cameras?.filter(camera => camera && typeof camera.id === "string" && camera.id && (id === camera.id
    || id.startsWith(camera.id) && /^[_.-]/.test(id.slice(camera.id.length))))
    .sort((left, right) => right.id.length - left.id.length)[0];
}

export async function readBlockingBoards(cwd: string, scope?: BlockingScope) {
  const { path } = await resolveWorkspacePath(cwd, "assets/blocking.json", true);
  const boards = await readBoards(path);
  return scope ? boards.filter(board => boardKey(board) === boardKey({ blockingScope: scope })) : boards;
}

export async function readBlocking(cwd: string, lookup: BlockingLookup = {}, ids: string[] = []): Promise<BlockingRecord | null> {
  let boards = await readBlockingBoards(cwd);
  const { scope, legacyShotId } = lookup;
  if (scope) {
    const scoped = boards.find(board => boardKey(board) === boardKey({ blockingScope: scope }));
    if (scoped) return scoped;
    // 老项目只有一个场次和一张无标识的板时，仍支持 C01 等原机位名。只在这种情况下扫描项目镜头。
    if (boards.length === 1 && !boards[0]!.blockingScope && lookup.onlyProjectScene?.()) return boards[0]!;
    const legacy = legacyShotId ? boards.filter(board => !board.blockingScope && board.cameras?.some(camera => camera?.id === legacyShotId)) : [];
    return legacy.length === 1 ? legacy[0]! : null;
  }
  if (legacyShotId) boards = boards.filter(board => !board.blockingScope || board.cameras?.some(camera => camera?.id === legacyShotId));
  if (boards.length === 1) return boards[0]!;
  for (const id of ids) {
    const matches = boards.map(board => ({ board, length: cameraForId(board, id)?.id.length ?? 0 }));
    const longest = matches.reduce((longest, match) => Math.max(longest, match.length), 0);
    if (!longest) continue;
    const best = matches.filter(match => match.length === longest);
    return best.length === 1 ? best[0]!.board : null;
  }
  return null;
}

/**
 * 检查走位板是否存在未声明动机的 180° 跳轴。
 * 生成前就拦住跨轴机位，避免花算力拍出左右颠倒的废片。
 */
export async function blockingAxisIssue(
  cwd: string,
  shotId?: string | string[],
  options: BlockingLookup & { axisCrossing?: string } = {},
): Promise<string | null> {
  if (options.axisCrossing?.trim()) return null;
  const ids = Array.isArray(shotId) ? shotId.filter(Boolean) : shotId ? [shotId] : [];
  if (!ids.length && !options.scope) return null;
  const record = await readBlocking(cwd, options, ids);
  if (!record?.axis?.crossing) return null;
  const sides = record.cameras?.map(camera => `${camera.id} ${camera.side > 0 ? "A侧" : camera.side < 0 ? "B侧" : "轴上"}`).join("、") ?? "";
  return `本场走位板「${record.scene?.name ?? "当前场次"}」存在 180° 机位跨轴（${sides}），剪辑会跳轴；请先将机位调整至轴线同侧，或在镜头 camera.axisCrossing 写明换轴动机`;
}

/**
 * 按镜头号取走位描述，注入提示词。
 * 有 excludedNames 时按当前可见人物与固定物件实时重算，避免在起幅剧透尚未入画的人物。
 */
export async function blockingLine(cwd: string, shotId?: string | string[], options: BlockingLookup & { landmarksOnly?: boolean; excludedNames?: string[] } = {}): Promise<string> {
  const ids = Array.isArray(shotId) ? shotId.filter(Boolean) : shotId ? [shotId] : [];
  if (!ids.length) return "";
  const record = await readBlocking(cwd, options, ids);
  if (!record) return "";
  const camera = ids.map(id => cameraForId(record, id)).find(Boolean);
  if (!camera?.blocking) return "";
  const { excludedNames = [] } = options;
  const scene = record.scene;
  const source = scene?.cameras?.find(item => item.id === camera.id);
  if (options.landmarksOnly) {
    const saved = excludedNames.length ? undefined : camera.landmarks;
    const landmarks = saved ?? (scene && source ? describeCamera(scene, source, !!record.blockingScope, excludedNames).landmarks : "");
    return landmarks ? `BLOCKING: ${landmarks}` : "";
  }
  const text = scene && source
    ? describeCamera(scene, source, !!record.blockingScope, excludedNames).blocking
    : camera.blocking;
  return text ? `BLOCKING: ${text}` : "";
}
