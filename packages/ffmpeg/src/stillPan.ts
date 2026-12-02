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

/** 单张图片的横移滤镜。输出保留原图比例，由调用方排版字幕或补边。 */
export function stillPanFilter({ direction, sourceWidth, sourceHeight, width, height, fps, frames, duration, offset = 0, speed = 1 }: StillPanOptions) {
  const fit = Math.min(width / sourceWidth, height / sourceHeight);
  const pictureWidth = Math.max(2, Math.round(sourceWidth * fit / 2) * 2);
  const pictureHeight = Math.max(2, Math.round(sourceHeight * fit / 2) * 2);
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
