import { positivePromptText } from "./runtime";

export interface MotionBudgetInput {
  prompt?: string;
  shotSpec?: Record<string, string | undefined>;
  duration?: number;
  referenceCount?: number;
  shotSize?: string;
  hasPerson?: boolean;
  actorCount?: number;
}

export interface MotionBudgetResult {
  score: number;
  ceiling: number;
  overloaded: boolean;
  breakdown: {
    subject: number;
    camera: number;
    environment: number;
    durationMultiplier: number;
    modifiers: number;
  };
  advice: string[];
  nightBeautifyRisk: boolean;
  nightAdvice: string;
}

const closeShotPattern = /特写|近景|大特写|中近景|\b(?:ecu|cu|mcu|close[- ]?up|medium close)\b/i;
const personCuePattern = /人物|角色|主角|男子|女子|男人|女人|少年|少女|老人|小孩|他|她|脸|眼神|手|表情|对白|说话|\b(?:man|woman|boy|girl|person|character|face|actor|actress|hands?)\b/i;

const subjectHighPattern = /奔跑|狂奔|冲刺|跌倒|摔倒|格斗|搏斗|打斗|厮杀|追逐|扑倒|翻滚|跳跃|飞跃|大幅转身|转身冲|\b(?:run(?:ning)?|sprint|fall(?:ing)?|fight(?:ing)?|combat|chase|leap|tumble|full turn)\b/i;
const subjectMidPattern = /走动|行走|迈步|起身|起立|站起|坐下|蹲下|跪下|伸手|拿起|放下|递出|推门|开门|关门|拔出|挥动|走向|走近|离开|\b(?:walk(?:ing)?|step|stand(?:ing)? up|sit(?:ting)?|squat|kneel|reach|grab|pick up|put down|open|close)\b/i;
const subjectLowPattern = /转头|抬头|低头|抬眼|眨眼|呼吸|点头|摇头|微动|侧身|停顿|看去|望向|\b(?:turn(?:ing)? (?:his|her|their) head|look(?:ing)?|blink|breath|nod|glanc|shift(?:ing)? weight)\b/i;

const cameraHighPattern = /环绕|环拍|360|升降|摇臂|甩镜|急摇|穿越|多轴|\b(?:orbit|crane|whip[- ]?pan|jib|multi[- ]?axis|360)\b/i;
const cameraMidPattern = /手持跟随|跟拍|推轨跟|移轨|稳定器跟随|环移|\b(?:handheld follow|steadicam|tracking follow|dolly with reframe)\b/i;
const cameraLowPattern = /推近|拉远|慢推|慢拉|缓推|横移|摇镜|俯仰|微移|跟移|\b(?:push[- ]?in|pull[- ]?back|dolly|pan|tilt|track(?:ing)?|handheld reframing)\b/i;
const cameraLockedPattern = /固定机位|固定镜头|机位不动|锁定机位|\b(?:locked|static camera|camera does not move)\b/i;

const envElements: RegExp[] = [
  /下雨|雨滴|雨水|暴雨|小雨|\brain(?:ing)?\b/i,
  /大风|微风|风吹|衣摆|发丝飘|头发飘|窗帘飘|\b(?:wind|gust|curtain|hair blowing|cloth)\b/i,
  /火光|火焰|燃烧|火星|爆炸|\b(?:fire|flame|sparks?|explosion)\b/i,
  /烟雾|蒸汽|水汽|浓雾|起雾|灰尘|\b(?:smoke|steam|fog|mist|dust)\b/i,
  /水波|浪花|涟漪|滴水|水流|\b(?:water|ripple|wave|drip|splash)\b/i,
  /下雪|雪花|飘雪|\bsnow(?:ing)?\b/i,
  /人群|群众|路人四散|众人|\b(?:crowd|passersby|bystanders)\b/i,
];

const fineHandsPattern = /手指|指尖|系扣|开锁|拧开|写字|翻页|捏|捻|涂抹|滴管|倒水|倾倒|拆信|拆封|穿针|拨动|按键|点烟|\b(?:fingers?|fingertips?|buttoning|unlock|write|writing|pour(?:ing)?|pinch|unfold|typing)\b/i;
const nightPattern = /夜景|夜晚|夜里|深夜|夜色|黑夜|凌晨|\bnight(?:time)?\b/i;
const exteriorPattern = /外景|户外|街道|街头|小巷|巷口|马路|广场|天台|室外|街头|\b(?:exterior|outdoor|street|alley|pavement|sidewalk|rooftop)\b/i;
const surfaceStatePattern = /干路面|干燥路面|干燥柏油|干地面|湿路面|积水|雨后|潮湿地面|\b(?:dry pavement|dry asphalt|dry street|matte asphalt|wet pavement|wet street|puddles?)\b/i;
const explicitNightControlPattern = /双色温|混合色温|分侧光源|不统一白平衡|保留暗部|死黑|不可读暗部|\b(?:mixed color temperature|deep black shadows|never balanced|darkness budget)\b/i;

/**
 * ACT: 启发式运动预算评估，方法参考 wuwangzhang1216/DirectorSKILL (MIT) 的 motion budget 模型。
 * 仅用于生成前预警（warn），不作为硬阻断，也不替代真实模型测试；上限：依赖中文/英文关键词匹配，无法识别隐含复合动作。
 */
export function evaluateMotionBudget(input: MotionBudgetInput): MotionBudgetResult {
  const spec = input.shotSpec ?? {};
  const rawCombined = [
    spec.shotSize,
    spec.cameraMove,
    spec.blocking,
    spec.action,
    spec.performance,
    spec.lighting,
    input.prompt,
  ].filter(Boolean).join("\n");
  const text = positivePromptText(rawCombined);
  const actionText = positivePromptText([spec.action, spec.performance, spec.blocking, input.prompt].filter(Boolean).join("\n"));
  const cameraText = positivePromptText([spec.cameraMove, input.prompt].filter(Boolean).join("\n"));
  const sizeText = [input.shotSize, spec.shotSize, text].filter(Boolean).join(" ");

  const subject = subjectHighPattern.test(actionText) ? 3
    : subjectMidPattern.test(actionText) ? 2
      : subjectLowPattern.test(actionText) ? 1 : 0;

  let camera = 0;
  if (cameraHighPattern.test(cameraText)) camera = 3;
  else if (cameraMidPattern.test(cameraText)) camera = 2;
  else if (cameraLowPattern.test(cameraText)) camera = 1;
  else if (cameraLockedPattern.test(cameraText)) camera = 0;

  const envHits = envElements.filter(pattern => pattern.test(text)).length;
  const hasCrowd = /人群|群众|四散|\bcrowd\b/i.test(text);
  const environment = envHits >= 3 ? 3 : envHits >= 2 || hasCrowd ? 2 : envHits === 1 ? 1 : 0;

  const duration = input.duration ?? 5;
  const durationMultiplier = duration > 20 ? 1.9 : duration > 10 ? 1.6 : duration > 5 ? 1.3 : 1;

  const hasPerson = input.hasPerson ?? personCuePattern.test(text);
  const isClose = closeShotPattern.test(sizeText);
  const extraActors = input.actorCount !== undefined
    ? Math.min(Math.max(0, input.actorCount - 1), 3)
    : (/两人|双方|二人|双人|三人|多人|彼此|互相|\b(?:two (?:men|women|people)|both|three people)\b/i.test(actionText) ? 1 : 0);
  const largeFace = hasPerson && isClose ? 1 : 0;
  const fineHands = fineHandsPattern.test(actionText) ? 1 : 0;
  const extraReferences = input.referenceCount && input.referenceCount > 1
    ? Math.min(input.referenceCount - 1, 3) : 0;
  const modifiers = extraActors + largeFace + fineHands + extraReferences;

  const score = Math.round(((subject + camera + environment) * durationMultiplier + modifiers) * 10) / 10;
  const ceiling = !hasPerson ? 8 : isClose ? 4 : 6;
  const overloaded = score > ceiling;

  const advice: string[] = [];
  if (overloaded) {
    if (camera >= 2) advice.push("先降运镜等级（改为固定机位或单轴慢推）");
    if (subject >= 3 && isClose) advice.push("近景叠加剧烈动作易变形，建议推远景别或拆成两镜");
    if (duration > 20) advice.push("单段超过 20 秒且动态复杂，尾段易漂移且返工成本高；建议沿因果边界拆成 12–20 秒甜区段，或先出 5 秒小样核对光影风格再跑长段");
    else if (duration > 8 && hasPerson) advice.push("单段含人物且超 8 秒，若出现后段漂移可沿因果切分或用首尾帧锚定");
    if (fineHands) advice.push("精细手部交互建议单独给短特写或借切镜规避连续接触");
    if (!advice.length) advice.push("保留单一主动作与单一运镜，多余环境动态或次要动作拆到邻镜");
  }

  const nightBeautifyRisk = nightPattern.test(text) && exteriorPattern.test(text)
    && !surfaceStatePattern.test(text) && !explicitNightControlPattern.test(text);
  const nightAdvice = nightBeautifyRisk
    ? "夜景外景易触发模型自动提亮死黑、加湿路面与体积光；建议写清地面干湿状态、分侧实际光源色温，并明确保留暗部区域"
    : "";

  return {
    score,
    ceiling,
    overloaded,
    breakdown: { subject, camera, environment, durationMultiplier, modifiers },
    advice,
    nightBeautifyRisk,
    nightAdvice,
  };
}
