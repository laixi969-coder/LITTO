# 动作编排资料：来源、修改与许可

核验日期：2026-10-06。星标来自当日 GitHub API，只用于记录选型背景，不代表单个技能的质量或生成效果。

| 上游 | 固定提交 | 仓库星标 | 采用范围 |
| --- | --- | ---: | --- |
| [irenerachel/fight-prompt-director](https://github.com/irenerachel/fight-prompt-director) | `fee4387b4c53a4b282efa67e143ac9b54d964150` | 54 | 动作因果、角色差异与输入参考分工 |
| [CY-CHENYUE/martial-arts-director-cy](https://github.com/CY-CHENYUE/martial-arts-director-cy) | `65c7c1dd35fcf4a01bfc1372ab506b60e2d0d26d` | 91 | SKILL.md、references/martial-arts-systems.md、references/choreography-beats.md、references/style-references.md 的体系选型、节奏与动作/摄影联合规划方法 |
| [nolanx-ai/nolanx.ai](https://github.com/nolanx-ai/nolanx.ai) | `595d86364377f654e24ddf2c9e875496d85e8246` | 1986 | skills/action-choreography-camera-logic/SKILL.md 的空间锚点、摄影动机、反应与恢复节拍；星标属于整个项目 |

修改声明：MILI MILI 于 2026-10-06 对上述方法做了中文归纳、删减和重新组织，形成 actionChoreography.md；没有原样安装上游工作流。适配本项目的 ShotSpec、资产先行和真实输出核验；删除固定模型、固定 15 秒/16 格、姿态配额、风格自动绑定服装场景、默认破坏以及分镜图保证逐格成片等假设。补充自然人体比例、模型能力边界、真实节拍证据与局部修复要求。上游作者不为这些修改背书。

另核验 [qualsenWeb/fight-video-create-skill](https://github.com/qualsenWeb/fight-video-create-skill)，83 星，提交 `8a5afd27822ebef540f2669c877cabeffa62256b`。其源代码与文档为 Apache-2.0，但 data/、reference/ 为 CC BY-NC-ND 4.0；未将其资料、样本、脚本或文档纳入本项目。未引入未经核验的模型效果承诺或外部安装命令。

## 2026-10-10 增补：漫剧老李

来源：[lixiaoxiao9888-create/manju-laoli-skill](https://github.com/lixiaoxiao9888-create/manju-laoli-skill)，固定提交 `079df685f7cf2f0de635362bd359c233db38f9fe`。仓库根目录与 short-drama-director/LICENSE 均为以下 MIT 许可。

采用范围：short-drama-director/references 下的 action-previs-15grid.md、combat-direction-engine.md、combat-rhythm-defense3state.md、action-cinematography-breakdown.md、xuanhuan-magic-combat.md 的表现分档、状态过渡、多人路径、接剪、长镜头与法术媒介方法。另查阅 martial-arts-arsenal.md、martial-arts-combat-library.md、authentic-martial-taxonomy.md，未移植其完整招式名录或将其中武术分类当作史实。

修改声明：MILI MILI 将上述方法归纳、删减并重新组织为 manjuActionDirection.md，接入 cinema 与 workflow 的按需读取流程。删除固定模型、强制 15 秒/宫格数量、招式配额、强制破坏/血腥、禁用静止与慢镜等绝对规则；不沿用完播率预测或未经本项目验证的模型效果结论。改用现有 ShotSpec 字段、用户已选媒体规格、模型能力查询和实际结果验收。没有执行或移植上游脚本，也没有安装其全套工作流。上游作者不为本项目修改背书。

2026-10-11 再核验主分支仍为上述提交。增补查阅 SKILL.md、asset-first-pipeline.md、segment-splicing.md、model-adapters.md、dialogue-speed-check.md、★ prompt-feeding-checklist.md、quality-gate-review.md，将资产实际投喂、具体接续状态、投喂精简和未验证示范标记补入本地专项。Q4 自然语言编译适配为 MILI MILI 自有实现，上游没有 Q4 专用分支；未移植其脚本、效果保证、确认门禁或模型专用语法。

2026-12-02 对照 V8.2.0-SLIM 的场次走位、分段承接与预演分工，将空间关系映射到 MILI MILI 的分场走位板，用已采用素材和实测末态核对镜头交接。正式成像沿用项目自己的视觉方案。[上游固定版本](https://github.com/lixiaoxiao9888-create/manju-laoli-skill/tree/5b7befe9d5ecde9ee4e624adf4456d4fe89aca2f)

MIT License

Copyright (c) 2026 Short-Drama Director Suite contributors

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

## 2026-11-14 增补：Fight Scene Director

来源：[ZzzAloong/fight-scene-director](https://github.com/ZzzAloong/fight-scene-director)，固定提交 `6265df37ae701449ef672f46db65ab15c4af9fc2`。参考 SKILL.md 与 references/trajectory-workflow.md 的轨迹图图例判读、人物/攻击/摄影机分层和交汇点动作校对，以自有表述补入 actionChoreography.md，衔接已有 blocking 与 camera.design。未采用固定图数、时长、镜头配额、强制胜负、自动夸张画风或默认破坏；未复制样例、上游代码或安装流程。图示与提示词不作为实际生成效果证据。

以下版权声明与本文件 MIT 许可中的授权、保留声明及免责条款共同适用于本节参考内容：

Copyright (c) 2026 AIZAO Aloong

## fight-prompt-director：MIT

MIT License

Copyright (c) 2026 fight-prompt-director contributors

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

## NolanX：MIT

MIT License

Copyright (c) 2026 NolanX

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


## CY-CHENYUE/martial-arts-director-cy：Apache-2.0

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

   Copyright [yyyy] [name of copyright owner]

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.


## 2026-10-11：写实与玄幻专项评估

- real-combat-director：https://github.com/lixiaoxiao9888-create/real-combat-director，提交 ed3e262e092b6bf13f8a733c7757325c4db84f1d。
- xuanhuan-combat-director：https://github.com/lixiaoxiao9888-create/xuanhuan-combat-director，提交 7a0567886d1137f2f54b6431793e3e36ccbbe948。

上述快照未提供明确 LICENSE。MILI MILI 仅评估其能力范围，自行编写 combatDesign.md，以通用动作、摄影和空间设计原则补充现有流程；未复制两仓库正文、具体招式/角色/场景库、数值参数或脚本，也不将同源仓库的 MIT 许可推定适用于它们。
