# 妆造方法来源与许可

2026-10-09 核对 GitHub 源码与根许可证，固定如下版本。外部技能作为研究材料，没有执行其命令、安装其流程或整体导入提示词。

| 项目与固定版本 | 采用范围 | 未采用 |
| --- | --- | --- |
| [starramble/design-transformation-video-skill](https://github.com/starramble/design-transformation-video-skill/tree/d9adf31e1a73ea5b214911c0f1b4df31903fc6cc)，SKILL.md | 身份与衣物分开约束、参考用途、穿戴顺序、接触与松手、前后状态排除 | 固定竖屏/镜头/时长、强制遮挡秒数、固定趣味节拍、默认成对饰品和全身姿态锁 |
| [Litreily/codex-skill-eastern-beauty-director](https://github.com/Litreily/codex-skill-eastern-beauty-director/tree/384210fdde84f58442215f421bb37570765f8989)，references/character-subject-system.md、references/oriental-visual-discipline.md | 妆发细化维度、服饰与行动相容、装饰层次服从观看重点 | 默认女性/东方幻想、角色或性格绑定脸型、同一人物系列必须换脸/发型、固定美体和永久表情限制 |
| [EVZheng-Lab/ad-asset-bible](https://github.com/EVZheng-Lab/ad-asset-bible/tree/8ed3496c880b9a3d51a859352c14e87d8952623a)（2026-12-05 核对，MIT），knowledge/costume-archetypes.md、references/how-to-write-character.md | 跨年代穿帮避雷、衣服“使用痕迹 / 打理迹象 / 失修”三态区分、首套服装成图兼任角色初始参考 | 禁用服制术语、过度压低装饰层次、固定 300 字上限、独立 HTML 报表壳与 build.mjs 脚本 |
| [zenstory-ai/drama-skills](https://github.com/zenstory-ai/drama-skills/tree/028d8698c5ce18d66dba4d6e975fa82fb294869e)（2026-12-05 核对，MIT），skills/short-drama-assets/references/continuity-and-locks.md | 跨镜核心服装静态名词锁定短语、图生视频已挂起始帧或造型参考图时的自动豁免边界 | 独立 `视觉设定.md` / `分镜.md` 文件格式、Python 检查脚本与 `LOCK-...` 固定槽位语法 |

MILI MILI 将局部方法改写为 characterStyling.md，并接入 workflow、breakdown、cinema、musicfilm、videoPromptDirector。剧情状态、现有字段映射、具体化穿法与配饰三轴、刚柔反差与群像检查、景别可见距离、漂移正向修法及对抗检查按 MILI MILI 链路独立原创补充。表演继续使用已接入的 [O-Side / NolanX 等来源](../../../cinema/references/performanceDirectionLicense.md)，本次核对 O-Side HEAD 仍为该文档已记录的版本，不重复宣称新增。

另筛选了 fal-ai-community/skills 的 character-design、chunpu/agent-skills 的 character-design 与 MatsuriMW/ai-character-design-skill；前两者未查到覆盖目标文件的明确许可证，后者为 CC-BY-NC-SA-4.0（非商业与相同方式共享），因此均未复制或改编其内容。目录中的其他子项目有许可证不代表整个仓库均获同样授权。

以下保留采用项目各自的 MIT 版权声明及共同许可正文；作者不为 MILI MILI 的修改或模型生成效果背书。

## starramble/design-transformation-video-skill

```text
MIT License

Copyright (c) 2026 bryanleeli

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Litreily/codex-skill-eastern-beauty-director

```text
MIT License

Copyright (c) 2026 litreily

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## EVZheng-Lab/ad-asset-bible 与 zenstory-ai/drama-skills

以下版权声明与上文 MIT License 正文中的授权、保留声明和免责条款共同适用于本文件登记的对应参考内容：

```text
Copyright (c) 2026 EV
Copyright (c) 2026 drama-skills contributors
```
