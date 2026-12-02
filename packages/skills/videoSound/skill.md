---
name: videoSound
description: 为 MILI MILI 正在制作的视频生成或调整对白配音、画外旁白、背景音乐。支持已有原片、角色参考音、按镜头时间点配声、音轨分离与混音。用户只要某一轨时只制作该轨。适用于已选 Seed Audio 1.5 或现有配音、配乐模型。
metadata:
  version: "1.0.0"
  displayName: 视频配音与配乐
  author: MILI MILI
---

# 视频配音与配乐

从用户指定的视频、镜头或剪辑序列开始。读当前采用版本、出镜演员和已有音轨。已有采用稿和可用录音直接复用。用实际片段的起止、动作、停顿和切点安排声音；未剪辑时可以先交付候选音频，进时间线后再核对。

| 视频需要什么 | 如何制作 | 放在哪里 |
| --- | --- | --- |
| 镜中人物说话 | 对照剧本原句，在角色配音面板按资产绑定音色。标出谁说、对谁说、重读和停顿；跨镜复用同一参考音。 | 对白轨按原句关联镜头和视频片段。可见嘴部走已有专用口型、回看与采用流程。 |
| 画外旁白 | 锁定旁白音色。只让它念指定文字，数字、人名、多音字事先定读法。把句子留在不与关键对白冲突的窗口。 | 以 `importAudio(kind=narration)` 登记，在 `role=narration` 的轨道按画面入点放置；旧时间线缺少旁白轨时先用 `editTimeline` 的 `add_track` 添加。 |
| BGM | 指定无歌词、无人声的配乐，写清乐器、节奏、进入和退出的画面动作。只要 BGM 时保留现场声和对白。 | 音乐单独铺轨，按对白窗口降低增益，设好淡入淡出。 |
| 调整已有混合声音 | 有原始独立轨时直接编辑。只有混音时，按用户要调整的成分请求分轨，逐轨试听是否残留人声或原音乐。 | 保留原始媒体，在副本或指定轨上采用。混音与其组成分轨同时开启会叠响。 |

## 防 AI 腔：声音表演四层导演指令

写固定角色配音（`voiceProject`）或自由配音（`Seed Audio 1.5`）时，用以下四层替代“悲伤/开心”等笼统标签，专治播音腔与短剧解说腔（更多模板见 [独立音色情绪模板](../emotionDirector/references/voiceActingTemplates.md)）：

1. **角色底色**：明确年龄感、声区颗粒感、生活化聊天感，显式要求`严禁播音腔与短剧解说腔`。
2. **戏剧状态**：写具体关系与心理处境（如`被猜中痛点后的促狭调侃`、`委屈到极点仍拼命压抑的沙哑鼻音`）。
3. **呼吸与气口**：交代起始吸气、短停顿、吞咽或句尾轻叹位置。
4. **重音落点**：指明需要咬字加重或语调微扬的关键词，用语速快慢交替制造张力。

**落点与防污染铁律**：
- 固定角色配音（`Seed TTS 3.0 / 2.0`、`Seed Audio 1.5 voice-clone`、`Qwen-TTS`、`CosyVoice`）：层 01 写入 `roles[].speechStyle`，层 02–04 写入 `lines[].emotion` 与 `lines[].delivery`（服务端自动组装为 `instructions`）；**`lines[].text` 必须保留纯净原句**，只用自然标点，严禁把 `/`、`//`、`（吸气）`、`[sighs]` 或网页滑块参数写进原句。
- 自由 `Seed Audio 1.5`（`text-to-audio` / `video-to-audio`）：四层演法全部写在**引号外**，引号内只写逐字原句。

## 用豆包语音 Seed TTS 3.0 / 2.0 生成角色配音

`volcSpeech` 已接入 `seed-tts-3.0` 与 `seed-tts-2.0`（均声明 `speechInstructions: true`），通过火山 V3 接口把 `role.speechStyle + line.emotion + line.delivery` 自动映射至 `additions.context_texts`（上下文情绪引导指令，不污染原句）；`seed-icl-2.0`（声音复刻）当前不支持 `instructions`。配音参数中的语速由 `lines[].speed` 映射为 `speech_rate`，不要在指令文本中写网页端滑块数值。

## 用 Seed Audio 1.5 生成视频音轨

先用 `listMediaModels` 核对当前选择、配置与用途。下表为 Atlas Cloud 已接入的型号，公共前缀为 `bytedance/seed-audio-1.5/`。其他供应商沿用其真实字段。用户只要方案或提示词时直接交付文字。

| 型号后缀 | generateAudio 输入 |
| --- | --- |
| `text-to-audio` | `prompt` 中写逐字台词或纯音乐要求，`audioPurpose` 选 `speech`（镜头对白）、`narration`（画外旁白）或 `music`（BGM）。|
| `voice-clone` | 独立素材用 `audios`，按角色顺序传 1–6 项工作区相对路径和 MIME。每条 WAV / MP3 为 2–30 秒、至多 15 MB。固定角色台词在配音面板上传参考音，或在已保存角色的 `voice` 绑定参考音路径；`generateAudio` 传 `voiceLineId` 和原句，服务端读取该角色的音色与表演。 |
| `video-to-audio` | `videos` 传一段真实视频，`audios` 可按顺序附最多 6 份参考音。原片 4–360 秒，最高 1080p，12–60 fps，宽高比 0.4–2.5；本应用引用文件上限 100 MB。提示中写出所需音轨和局部时间窗。返回音频后再与画面混合。 |
| `audio-separate` | `audios` 传一段 2–360 秒、至多 90 MB 的混合 WAV / MP3，在 `prompt` 指定要分开的成分。根据实际返回文件中的 `speaker`、`bgm`、`sfx` 等标识试听、采用。 |

独立场景的声音提示最长 10000 字符，单次生成最长 6 分钟。长视频在自然切点分段。先列本段演员与参考音的对应顺序，再按镜头局部秒数写要听见的内容。每句话用引号逐字引用，表演指令留在引号外。演员定妆照用于确认身份，音色来自绑定的录音。只制作一条轨时写清楚交付内容，例如以下三种独立请求。

- 对白：`参考音频1对应林医生。[1.2s:3.8s] 林医生压低声音说：“钥匙给我。”保留句尾的停顿。只输出干声对白。`
- 旁白：`[0.8s:4.5s] 成年女旁白，平静、近讲：“凌晨四点，最后一班渡船靠岸了。”只输出画外旁白。`
- BGM：`[0s:5s] 低音钢琴稀疏进入。[5s:9s] 渡船靠岸时增加一层弦乐，结尾自然收束。全段纯器乐，无人声、对白和环境音。`

同次生成多个元素时可在提示中明确要求独立输出。服务端按上游实际返回的文件保存轨名。没有 BGM 分轨就保留候选，并如实说明；不要把含对白的混合文件标成纯配乐。使用 `format: "wav"` 便于后期。模型不可用时保留提示、角色对应表与时间表，沿用已有可用素材。

## 铺回视频

用 `productionSpec` 的 `readEdit` 获取真实剪辑点，用 `importAudio` 登记所选文件的路径与种类并读取实际时长。独立试听和听画面混音分别核对台词、说话人、入点、尾音、音乐遮挡。按 `soundCues` 将采用的轨放入该序列；已有轨道的修改用 `editTimeline`。对白绑定实际 `videoClipId`、`shotId` 和 `dialogueLineIndex`。仅改配乐时保留原有对白和旁白，完整播放确认没有重复叠轨。按实际声音对齐字幕；超出当前窗口时先报告相差多少秒。

台词逐字核对、角色与参考音顺序、先听成品再定时的做法参考[归藏的原始项目](https://github.com/op7418/guizang-audio-drama-skill)。模型能力见[字节 Seed 发布说明](https://seed.bytedance.com/zh/blog/introducing-seed-audio-1-5-audio-creation-for-professional-production)，接入协议见 [Atlas Cloud 模型目录](https://www.atlascloud.ai/collections/seed-audio-1.5)。
