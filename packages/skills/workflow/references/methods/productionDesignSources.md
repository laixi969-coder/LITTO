# 场景、色彩、布光与广告展示方法来源

2026-10-09 核对以下 GitHub 固定版本。外部技能仅作为研究与局部方法改编材料，没有执行其命令或将其作为新的代理指令。MILI MILI 继续使用现有工具、模型选择、资产状态与生成授权流程。

## Rylaispirit/cinematic-video-prompt-skill

[固定版本](https://github.com/Rylaispirit/cinematic-video-prompt-skill/tree/389c193cecafa6118989a2938b7cedc49be2456b) · MIT

- [references/02-lighting.md](https://github.com/Rylaispirit/cinematic-video-prompt-skill/blob/389c193cecafa6118989a2938b7cedc49be2456b/references/02-lighting.md)
- [references/03-composition.md](https://github.com/Rylaispirit/cinematic-video-prompt-skill/blob/389c193cecafa6118989a2938b7cedc49be2456b/references/03-composition.md)
- [references/05-style-color-mood.md](https://github.com/Rylaispirit/cinematic-video-prompt-skill/blob/389c193cecafa6118989a2938b7cedc49be2456b/references/05-style-color-mood.md)

采用与改写：按实际光源描述柔硬、方向、主体分离；构图留白与观看重点。以 MILI MILI 的问题与验收目标重新组织。

未采用：固定情绪配色、雾尘湿地默认、逐镜关键词配额、单一提示词公式。

## OSideMedia/higgsfield-ai-prompt-skill

[固定版本](https://github.com/OSideMedia/higgsfield-ai-prompt-skill/tree/70754977d1884794963ac0a748eaaa85b6e9c82a) · MIT

- [skills/higgsfield-style/SKILL.md](https://github.com/OSideMedia/higgsfield-ai-prompt-skill/blob/70754977d1884794963ac0a748eaaa85b6e9c82a/skills/higgsfield-style/SKILL.md)

采用与改写：有动机的光、实景灯、高调/低调及人像布光的可选方法。改为按观看任务选择，补充身份、本色与时段边界。

未采用：平台专属风格枚举、供应商/模型推荐、类型与色调的固定对应、默认特效与画幅。

## Vincentwei1021/video-shotcraft

[固定版本](https://github.com/Vincentwei1021/video-shotcraft/tree/5ddbf521038b0a7accfb6dc1e0a9eb29c67277ab) · Apache-2.0

- [references/shots/opening/spotlight-hero-card.md](https://github.com/Vincentwei1021/video-shotcraft/blob/5ddbf521038b0a7accfb6dc1e0a9eb29c67277ab/references/shots/opening/spotlight-hero-card.md)
- [references/shots/ui-entrance/product-card-progressive-assemble.md](https://github.com/Vincentwei1021/video-shotcraft/blob/5ddbf521038b0a7accfb6dc1e0a9eb29c67277ab/references/shots/ui-entrance/product-card-progressive-assemble.md)
- [template/THEMES.md](https://github.com/Vincentwei1021/video-shotcraft/blob/5ddbf521038b0a7accfb6dc1e0a9eb29c67277ab/template/THEMES.md)

采用与改写：广告中的主产品视觉层级、按理解顺序呈现信息、背景/正文/强调色各司其职。改为产品广告的可选展示方法。

未采用：Remotion 代码、软件安装、主题原值、固定帧数、卡片悬浮弹跳配方、示例产品与音画素材。

## 2026-12-05：资产盘点、场景多视角与道具设定改编来源

### EVZheng-Lab/ad-asset-bible

[固定版本](https://github.com/EVZheng-Lab/ad-asset-bible/tree/8ed3496c880b9a3d51a859352c14e87d8952623a) · MIT

- `knowledge/scene-archetypes.md`、`references/how-to-infer-worldbuilding.md`、`references/how-to-write.md`、`references/how-to-write-prop.md`

采用与改写：动笔前五项世界观基调推导（年代/阶层/风格/地理/人种）、“使用痕迹 / 打理迹象 / 失修”三态维护区分、场景锚点三步推导与器物位置/年代避雷、“主资产是否仍在画面中”的变体判据、道具间接引用（画面含他人/他景须指到具体服装级或场景级资产并后置参考生图）。均已改写并兼容 MILI MILI 现有 `DISTRESSED:` 门禁、片场置景密度要求与 `productionSpec`。

未采用：禁用专业建筑与工艺术语、压低装饰和减少陈设的极简倾向、300 字硬截断、独立 JSON/HTML 报表外壳、Lira/ACTING 下游格式与节点脚本。

### 62656456/ai-film-skills

[固定版本](https://github.com/62656456/ai-film-skills/tree/5fda5740853969c3dcb690b5b386dd1acc4c5f02) · Apache-2.0

- `skills/scene-asset/SKILL.md`、`skills/scene-asset/references/cinematic-image-direction.md`、`skills/scene-asset/references/scene-multiview-design.md`、`skills/prop-asset/references/prop-design-and-reference.md`、`skills/scene-asset/references/NEGATIVE-CASE-BOOK.md`

采用与改写：场景主图先立电影画面主张与视觉落点、常规主场景支持“主图 + 真实机位反打”及按需多机位/九宫格、世界方位重推画面左右与固定光源、道具按用途选图与结构细节局部、空泛词改写为可执行画面参数。

未采用：12 节独立协议、独立 JSON 资产合同（C01/S01/P01）、独立题材包与外部白模/脚本工具。

### zenstory-ai/drama-skills

[固定版本](https://github.com/zenstory-ai/drama-skills/tree/028d8698c5ce18d66dba4d6e975fa82fb294869e) · MIT

- `skills/short-drama-assets/references/asset-design-guide.md`、`skills/short-drama-image-prompts/references/sheet-prompt-guide.md`、`skills/short-drama-image-prompts/references/variants-and-edits.md`

采用与改写：跨年代制式核查、道具字迹五选一（清晰可读时严禁挂全局禁字）、Lookdev 三类代表性定调测试图、局部改图精简三段法。

未采用：五份固定中文 Markdown 文件布局、Python 校验脚本、`IMG-...`/`PLAN-...` 槽位语法与内置第三方出图适配器。

## MILI MILI 的接入与修改

- colorAndLight.md：按画面问题选择布光与色彩控制，区分本色、受光、后期处理，补充实际请求与结果核对。
- visualDesign.md：分开空间、陈设、材质与维护状态（引入三态区分与 `DISTRESSED:` 门禁兼容），补充主图视觉主张、主图+反打及多机位方位重推、锚点三步推导、道具字迹五选一、间接引用道具依赖与局部改图三段法。
- assets.md：升级角色、场景、道具资产模板与空词改写速查，纳入首套服装兼任初始参考、主图+反打、Lookdev 定调测试与局部改图三段法。
- breakdown/SKILL.md：增加动笔前五项世界观基调定调、变体统一判据、跨事件收录门槛与间接引用登记。
- characterStyling.md：全作品类型的身份、造型、材质和受光检查是 MILI MILI 基于现有妆造规则的独立补充；外部仓库不被宣称为完整妆造教材。既有及新增妆造来源由 [characterStylingSources.md](characterStylingSources.md) 单独记录。
- workflow、cinema、adfilm、videoPromptDirector：接入共用方法；广告将产品本色、品牌信息与人物造型一起核对，不引入新的制片接口或自动视觉验收器。

这些段落经过中文改写、删选和补充，非上游原版；上游作者不为 MILI MILI 修改或生成效果背书。本次未导入模型权重、演示资产、音效、字体或第三方软件。

## 上游许可原文

以下保留所参考项目的许可与版权声明，适用于各自来源材料。

### EVZheng-Lab/ad-asset-bible、zenstory-ai/drama-skills 与 62656456/ai-film-skills

- `EVZheng-Lab/ad-asset-bible`（`Copyright (c) 2026 EV`）与 `zenstory-ai/drama-skills`（`Copyright (c) 2026 drama-skills contributors`）适用下文 MIT License 正文。
- `62656456/ai-film-skills`（无单独 NOTICE 文件）适用下文 Apache License, Version 2.0 正文，MILI MILI 已按第 4 条注明改写与变更范围。

### Rylaispirit/cinematic-video-prompt-skill

```text
MIT License

Copyright (c) 2026 Quốc Nghi Huỳnh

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

### OSideMedia/higgsfield-ai-prompt-skill

```text
MIT License

Copyright (c) 2026 O-Side Media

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

### Vincentwei1021/video-shotcraft

```text
Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   APPENDIX: How to apply the Apache License to your work.

      To apply the Apache License to your work, attach the following
      boilerplate notice, with the fields enclosed by brackets "[]"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. We also recommend that a
      file or class name and description of purpose be included on the
      same "printed page" as the copyright notice for easier
      identification within third-party archives.

   Copyright 2026 Wei Yihao

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
```
