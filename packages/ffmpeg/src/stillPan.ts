type StillPanOptions = {
  direction: "left" | "right";
  sourceWidth: number;
  sourceHeight: number;
  width: number;
  height: number;
  fps: number;
  frames: number;
  duration: number;
  offset?: number;
  speed?: number;
};

function pictureSize({ sourceWidth, sourceHeight, width, height }: StillPanOptions) {
  const fit = Math.min(width / sourceWidth, height / sourceHeight);
  return { pictureWidth: Math.max(2, Math.round(sourceWidth * fit / 2) * 2), pictureHeight: Math.max(2, Math.round(sourceHeight * fit / 2) * 2) };
}

/** 单张图片的横移滤镜。输出保留原图比例，由调用方排版字幕或补边。 */
export function stillPanFilter(options: StillPanOptions) {
  const { direction, fps, frames, duration, offset = 0, speed = 1 } = options;
  const { pictureWidth, pictureHeight } = pictureSize(options);
  // ACT: 常规画幅用两倍采样；长边超过 4096 的成片沿用原尺寸，限制额外编码内存。
  const sample = Math.max(1, Math.min(2, 4096 / Math.max(pictureWidth, pictureHeight)));
  const workWidth = Math.round(pictureWidth * sample / 2) * 2;
  const workHeight = Math.round(pictureHeight * sample / 2) * 2;
  const progress = `clip((${offset}+on*${speed}/${fps})/${duration},0,1)`;
  const travel = `0.5${direction === "right" ? "-" : "+"}0.5*cos(PI*${progress})`;
  return [
    "trim=end_frame=1",
    `scale=${workWidth}:${workHeight}:flags=lanczos`,
    "format=yuv444p",
    `zoompan=z=1.04:x='(iw-iw/zoom)*(${travel})':y='(ih-ih/zoom)/2':d=${frames}:s=${workWidth}x${workHeight}:fps=${fps}`,
    `scale=${pictureWidth}:${pictureHeight}:flags=lanczos`,
    "setsar=1",
    "format=yuv420p",
  ].join(",");
}

export function samePictureAspect(width: number, height: number, otherWidth: number, otherHeight: number) {
  return width > 0 && height > 0 && otherWidth > 0 && otherHeight > 0 && Math.abs(otherWidth * height / (otherHeight * width) - 1) <= 0.01;
}

/** 深度图按原图构图对齐，白近黑远。返回可在预演和正式剪辑中接入的同一滤镜图。 */
export function stillPanGraph(options: StillPanOptions, imageInput: number, depth?: { input: number; width: number; height: number }) {
  if (!depth) return `[${imageInput}:v]${stillPanFilter(options)}`;
  const { sourceWidth, sourceHeight, direction, fps, frames, duration, offset = 0, speed = 1 } = options;
  if (!samePictureAspect(sourceWidth, sourceHeight, depth.width, depth.height)) {
    throw new Error("深度图与原图画幅不一致，请使用同一构图的近白远黑深度图");
  }
  const { pictureWidth, pictureHeight } = pictureSize(options);
  // ACT: 单视图只做小幅横移，保留裁切余量；无法补出被前景遮挡的背面。
  const margin = Math.min(40, Math.max(1, Math.round(pictureWidth * 0.012)));
  const width = pictureWidth + 2 * margin;
  const height = Math.max(2, Math.round(pictureHeight * width / pictureWidth / 2) * 2);
  const mapScale = Math.min(1, 768 / Math.max(width, height));
  const mapSize = `${Math.max(2, Math.round(width * mapScale / 2) * 2)}:${Math.max(2, Math.round(height * mapScale / 2) * 2)}`;
  const repeat = `loop=loop=-1:size=1:start=0,settb=1/${fps},setpts=N,fps=${fps},trim=end_frame=${frames}`;
  const progress = `clip((${offset}+N*${speed}/${fps})/${duration},0,1)`;
  const amplitude = direction === "right" ? -margin : margin;
  const prefix = `pan${imageInput}`;
  return [
    `[${imageInput}:v]trim=end_frame=1,scale=${width}:${height}:flags=lanczos,format=gbrp,${repeat}[${prefix}Image]`,
    `[${depth.input}:v]trim=end_frame=1,scale=${mapSize}:flags=bilinear:out_range=full,format=gray,${repeat},geq=lum='128+round(${amplitude}*cos(PI*${progress})*lum(X,Y)/255)':i=nearest,scale=${width}:${height}:flags=bilinear:in_range=full:out_range=full,format=gbrp[${prefix}X]`,
    `color=c=0x808080:s=${width}x${height}:r=${fps},format=gbrp,trim=end_frame=${frames}[${prefix}Y]`,
    `[${prefix}Image][${prefix}X][${prefix}Y]displace=edge=mirror,crop=${pictureWidth}:${pictureHeight},setsar=1,format=yuv420p`,
  ].join(";");
}
