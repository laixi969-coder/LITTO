<template>
  <el-drawer v-model="visible" :title="section === 'assets' ? '资产库' : '镜头制作'" size="min(1180px, 100vw)" :beforeClose="closePanel" :destroyOnClose="false">
    <div class="productionPanel" :aria-busy="busy">
      <p v-if="error" class="errorMessage" role="alert">{{ error }}</p>
      <p v-if="message" class="statusMessage" role="status">{{ message }}</p>
      <nav class="productionTabs" aria-label="制作步骤">
        <button v-for="item in tabs" :key="item.id" type="button" :disabled="busy || batchBusy" :aria-pressed="section === item.id" @click="run(async () => { await saveShot(); section = item.id; if (item.id === 'media') await refreshMedia(); })">{{ item.label }}</button>
      </nav>
      <fieldset :disabled="busy || batchBusy || castingBusy || !projectId">
        <template v-if="section === 'world'">
          <h3>世界与影调</h3>
          <div class="fieldGrid">
            <label v-for="field in worldFields" :key="field[0]">{{ field[1] }}<textarea v-model="world[field[0]]" rows="2" @input="worldDirty = true" /></label>
            <label v-for="field in lookFields" :key="field[0]">{{ field[1] }}<textarea v-model="look[field[0]]" rows="2" @input="worldDirty = true" /></label>
          </div>
          <button type="button" @click="run(saveWorld)">保存世界与影调</button>
        </template>
        <template v-else-if="section === 'assets'">
          <nav class="assetTypeTabs" aria-label="资产类型">
            <button v-for="item in assetTypeTabs" :key="item[0]" type="button" :aria-pressed="assetTypeFilter === item[0]" @click="run(() => selectAssetType(item[0]))">{{ item[1] }}</button>
          </nav>
          <h3>{{ assetTypeFilter === 'Character' ? '角色库' : '跨项目资产库' }}</h3>
          <p class="reviewHint">上传照片或生成定妆图，保存并采用资产后收藏。资产库独立保存参考图，各项目导入后可单独修改；按上方类型分别查看人物、场景与道具。</p>
          <characterPicker v-if="assetTypeFilter === 'Character'" ref="castingPicker" v-model="selectedCharacters" alwaysOpen :projectId="projectId" :projectAssets="assets" :disabled="busy" @busy="castingBusy = $event" @imported="run(refreshAssetLibrary)" @changed="run(refreshAssetLibrary)" />
          <details class="libraryManagement" :open="assetTypeFilter !== 'Character'"><summary>管理资产库（收藏、筛选与删除）</summary>
          <details class="libraryFilters"><summary>搜索与筛选</summary>
            <div class="fieldGrid">
              <label>名称或描述<input v-model="libraryFilter.q" @keyup.enter="run(searchLibraryAssets)" /></label>
              <label>收藏<select v-model="libraryFilter.favorite"><option value="">全部</option><option value="true">只看收藏</option></select></label>
              <label>类型<select v-model="libraryFilter.type"><option value="">全部</option><option v-for="item in assetTypes" :key="item[0]" :value="item[0]">{{ item[1] }}</option></select></label>
              <label v-for="axis in personaAxes" :key="axis.key">{{ axis.label }}<select v-model="libraryFilter[axis.key]"><option value="">不限</option><option v-for="pole in axis.poles" :key="pole[0]" :value="pole[0]">{{ pole[1] }}</option></select></label>
            </div>
            <button type="button" @click="run(searchLibraryAssets)">检索资产库</button>
          </details>
          <ul class="libraryList"><li v-for="entry in libraryAssets" :key="entry.id">
            <figure v-if="entry.media"><el-image class="libraryPortrait" :src="mediaUrl(entry.media.url)" :alt="entry.name" :previewSrcList="(entry.images?.length ? entry.images : [entry.media]).map((image: any) => mediaUrl(image.url))" :previewTeleported="true" fit="contain" /></figure>
            <div class="libraryMeta"><strong>{{ entry.name }}</strong><span>{{ assetTypeLabel(entry.type) }} · {{ entry.images?.length || 1 }} 张参考图 · 复用 {{ entry.reuseCount }} 次<template v-if="hasPersonaTags(entry.personaTags)"> · {{ personaSummary(entry.personaTags) }}</template></span><details><summary>资产详情</summary><p>{{ entry.description }}</p><p v-for="(invariant, index) in entry.invariants" :key="index">{{ invariant }}</p></details></div>
            <button type="button" :aria-pressed="entry.favorite" @click="run(() => toggleFavorite(entry))">{{ entry.favorite ? '取消收藏' : '收藏' }}</button>
            <button type="button" :disabled="importedCharacterIds.includes(entry.id)" @click="run(() => importLibraryAsset(entry))">{{ importedCharacterIds.includes(entry.id) ? '已在本项目' : '导入本项目' }}</button>
            <button type="button" @click="run(() => removeLibraryAsset(entry))">从库中删除</button>
          </li></ul>
          <p v-if="librarySearched && !libraryAssets.length" class="reviewHint">资产库暂无匹配资产。</p>
          </details>
          <h3>本项目资产</h3>
          <ul class="projectAssetGrid"><li v-for="item in filteredProjectAssets" :key="item.id">
            <button class="assetCard" type="button" :aria-label="'查看角色：' + item.name" @click="run(() => editAsset(item))">
              <img v-if="assetPortraits[item.attributes?.authoritativeReference]" :src="mediaUrl(assetPortraits[item.attributes.authoritativeReference])" :alt="item.name" loading="lazy" />
              <strong>{{ item.name }}</strong><span>v{{ item.version }} · {{ item.approvalStatus === 'approved' ? '已批准' : '草稿' }}</span>
            </button>
            <button v-if="item.approvalStatus !== 'approved'" type="button" @click="run(() => approveAsset(item.id))">批准此资产</button>
            <button v-else-if="librarySourceVersions.get(item.id) !== item.version" type="button" @click="run(() => publishAsset(item.id))">{{ librarySourceVersions.has(item.id) ? "更新资产库" : "收藏到资产库" }}</button>
            <button type="button" @click="run(() => removeAsset(item))">删除资产</button>
          </li></ul>
          <details ref="assetEditor" class="assetEditor">
            <summary>{{ editingAsset ? "编辑资产：" + asset.name : "新增资产（上传 / 生成）" }}</summary>
            <p class="reviewHint">只填名称即可建立。已有四视图或定妆图直接在下面选图，不用重填设定；其余字段按需展开。</p>
            <div class="fieldGrid">
              <label>类型<select v-model="asset.type"><option v-for="item in assetTypes" :key="item[0]" :value="item[0]">{{ item[1] }}</option></select></label>
              <label v-if="asset.type === 'Wardrobe'">造型所属角色<select v-model="asset.wornBy" :disabled="!!assetDetails.attributes?.characterLook"><option value="">独立服装</option><option v-for="person in assets.filter(item => item.type === 'Character')" :key="person.id" :value="person.id">{{ person.name }}</option></select></label>
              <label>名称<input v-model="asset.name" /></label>
              <label>{{ asset.wornBy ? "该角色穿着本套造型的定装图" : "定妆参考图（可选）" }}<select v-model="asset.authoritativeReference"><option value="">未选择</option><option v-for="image in assetImages" :key="image.id" :value="image.id">{{ image.source === 'upload' ? '上传' : '生成 / 导入' }} · {{ image.id.slice(-8) }}</option></select></label>
              <label>上传参考照片（可选）<input type="file" accept="image/png,image/jpeg,image/webp" @change="run(() => uploadReference($event, true))" /></label>
            </div>
            <img v-if="assetImage" class="assetPortrait" :src="mediaUrl(assetImage.url)" :alt="`${asset.name || '角色'}定妆参考`" />
            <div v-if="editingAsset && (asset.type === 'Character' || asset.type === 'Creature')" class="fieldGrid">
              <label>上传角色音色参考<input type="file" accept="audio/mpeg,audio/wav,audio/x-wav" @change="run(() => uploadAssetAudio($event))" /></label>
              <label>角色音色参考<select v-model="assetAudioReference"><option value="">选择音频</option><option v-for="ref in references.filter(item => item.kind === 'audio')" :key="ref.id" :value="ref.id">{{ ref.name }}</option></select></label>
              <button type="button" :disabled="!assetAudioReference" @click="run(bindAssetAudio)">绑定音色</button>
              <div v-for="item in assetAudioBindings" :key="item.id">{{ references.find(ref => ref.id === item.referenceId)?.name }} <button type="button" @click="run(() => removeAssetAudio(item))">解除绑定</button></div>
            </div>
            <div v-if="asset.type === 'Character' && editingAsset" class="characterLooks">
              <h3>本片造型</h3>
              <characterLook name="默认定装" :imageUrl="lookImage(asset.authoritativeReference || assetDetails.defaultLookReference)" :detail="asset.defaultCostume" />
              <button v-for="look in characterLooks(editingAsset)" :key="look.id" type="button" @click="run(() => editAsset(look))"><characterLook :name="look.name" :imageUrl="lookImage(look.attributes?.authoritativeReference)" /></button>
              <button type="button" @click="run(startCharacterLook)">新增造型</button>
            </div>
            <details class="assetImagePicker">
              <summary>从上传或生成结果中选图（{{ assetImages.length }}）</summary>
              <button type="button" @click="run(refreshAssetLibrary)">刷新图片</button>
              <div class="assetImageGrid"><button v-for="image in assetImages" :key="image.id" type="button" :aria-pressed="asset.authoritativeReference === image.id" :aria-label="`选择定妆图 ${image.id.slice(-8)}`" @click="asset.authoritativeReference = image.id"><img :src="mediaUrl(image.url)" alt="" loading="lazy" /><span>{{ image.source === 'upload' ? '上传照片' : '生成 / 导入' }} · {{ image.id.slice(-5) }}</span></button></div>
            </details>
            <details class="assetAdvanced">
              <summary>更多设定（可选）：生成约束、表演习惯与检索标签</summary>
              <div class="fieldGrid">
                <label>{{ asset.type === 'Wardrobe' && asset.wornBy ? '本套服装、妆发与配饰' : '几何、肤质、材质与空间说明' }}<textarea v-model="asset.description" /></label>
                <label>不可改变的特征（每行一项）<textarea v-model="asset.invariants" /></label>
                <template v-if="asset.type === 'Character'">
                  <label>跨造型保留的身份特征<textarea v-model="asset.identityDescription" /></label>
                  <label>默认定装的穿搭<textarea v-model="asset.defaultCostume" /></label>
                  <label>说话与演唱习惯<textarea v-model="asset.speech" /></label>
                  <label>表演与行为习惯<textarea v-model="asset.behavior" /></label>
                </template>
                <label v-for="axis in personaAxes" :key="axis.key">{{ axis.label }}<select v-model="asset.personaTags[axis.key]"><option value="">未指定</option><option v-for="pole in axis.poles" :key="pole[0]" :value="pole[0]">{{ pole[1] }}</option></select></label>
              </div>
              <details class="assetImagePicker"><summary>角色参考组（正面、侧面、背面等）</summary>
                <div class="assetImageGrid"><label v-for="image in assetImages" :key="image.id"><img :src="mediaUrl(image.url)" alt="" loading="lazy" /><input v-model="asset.referenceMediaIds" type="checkbox" :value="image.id" :aria-label="`保留参考图 ${image.id.slice(-8)}`" />保留此参考</label></div>
              </details>
              <p class="reviewHint">气质标签仅用于资产库检索与去重，不参与生成；不凭性别、年龄或职业预设脸型。</p>
            </details>
            <button v-if="asset.type === 'Character' || asset.type === 'Wardrobe' && asset.wornBy" type="button" :disabled="!asset.name.trim()" @click="run(generateCharacter)">{{ asset.wornBy ? '创作本套定装图' : '创作角色定妆' }}</button>
            <button type="button" :disabled="!asset.name.trim()" @click="run(createAsset)">{{ editingAsset ? '保存为新版本' : '建立资产' }}</button><button v-if="editingAsset || asset.wornBy" type="button" @click="clearAsset">取消编辑</button>
            <ul v-if="editingAsset"><li v-for="version in assetVersions" :key="version.version">v{{ version.version }} · {{ version.approvalStatus }} <button v-if="version.approvalStatus === 'approved'" type="button" @click="run(() => rollbackAsset(version.version))">恢复此版本</button></li></ul>
          </details>
        </template>
        <template v-else-if="section !== 'edit'">
          <div class="shotNavigation">
            <label>当前集 / 序列<select :value="sequenceId" @change="run(() => selectSequence(($event.target as HTMLSelectElement).value))"><option value="">选择集 / 序列</option><option v-for="item in sequences" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
            <button type="button" @click="run(createEpisode)">新建下一集</button>
            <label>当前镜头<select :value="shotId" @change="run(() => selectShot(($event.target as HTMLSelectElement).value))"><option value="">选择镜头</option><option v-for="item in sequenceShots" :key="item.id" :value="item.id">{{ item.ord + 1 }} · {{ item.title }}</option></select></label>
            <button type="button" @click="run(createShot)">新建镜头</button>
            <button v-if="shotId" type="button" @click="run(() => locateShot(shotId, draft.title))">定位当前镜头画布</button>
          </div>
          <template v-if="section === 'overview'">
            <button type="button" @click="run(refreshOverview)">刷新镜头总览</button>
            <shotOverview :shots="sequenceShots" :selectedId="shotId" @open="(id, tab) => openShot(id, tab)" @locate="(id, title) => run(() => locateShot(id, title))" />
          </template>
          <template v-if="section === 'media'">
            <h3>项目素材与生成历史</h3>
            <p>选择目标镜头后，将已有素材加入候选，或转为参考后设置用途与锁定强度。</p>
            <button type="button" @click="run(refreshMedia)">刷新素材</button>
            <label>筛选<select v-model="mediaFilter"><option value="">全部媒体</option><option value="image">图片</option><option value="video">视频</option><option value="audio">音频</option></select></label>
            <div class="mediaGrid"><article v-for="item in projectMedia.filter(item => !mediaFilter || item.mime.startsWith(mediaFilter + '/'))" :key="item.id">
              <img v-if="item.mime.startsWith('image/')" :src="mediaUrl(item.url)" alt="项目素材" loading="lazy" />
              <video v-else-if="item.mime.startsWith('video/')" :src="mediaUrl(item.url)" controls preload="metadata" />
              <audio v-else-if="item.mime.startsWith('audio/')" :src="mediaUrl(item.url)" controls preload="metadata" />
              <small>{{ item.createdAt }} · {{ item.id.slice(-6) }}</small>
              <span v-for="version in item.versions" :key="version.id">{{ version.title }} · {{ mediaVersionLabel(version.status) }}<small v-if="version.jobId"> · 生成 {{ version.jobId.slice(-6) }}</small></span>
              <button v-if="!item.mime.startsWith('audio/')" type="button" :disabled="!shotId" @click="run(() => reuseMedia(item))">加入「{{ draft?.title || '所选镜头' }}」候选</button>
              <button type="button" :disabled="!shotId" @click="run(() => referenceMedia(item))">转为参考并设置用途</button>
            </article></div>
          </template>
          <div v-if="missingCanvasShot" role="status">该镜头尚未出现在项目画布中。<button type="button" @click="run(() => locateShot(missingCanvasShot!.id, missingCanvasShot!.title, true))">在当前画布建立镜头组</button></div>
          <template v-if="draft && section === 'shot'">
            <div class="fieldGrid" @input="dirty = true" @change="dirty = true">
              <label>镜头名称<input v-model="draft.title" /></label>
              <label>接戏来源<select v-model="draft.continuityFromShotId"><option :value="null">沿用本集前镜（首镜从资产基线开始）</option><option v-for="item in continuityShots" :key="item.id" :value="item.id">{{ sequences.find(sequence => sequence.id === item.sequenceId)?.name }} · {{ item.ord + 1 }} · {{ item.title }}</option></select></label>
              <label>镜头职责<select v-model="draft.narrativeFunction"><option v-for="item in functions" :key="item[0]" :value="item[0]">{{ item[1] }}</option></select></label>
              <label>动作与起止<textarea v-model="draft.action" /></label>
              <label>计划使用时长（秒）<input v-model.number="draft.duration" type="number" min="1" max="3600" /></label>
              <label v-for="field in cameraFields" :key="field[0]">{{ field[1] }}<input v-model="draft.camera[field[0]]" /></label>
              <label>焦段（mm）<input v-model.number="draft.camera.lensMm" type="number" min="1" max="2000" /></label>
              <label v-for="field in lightingFields" :key="field[0]">{{ field[1] }}<textarea v-model="draft.lighting[field[0]]" rows="2" /></label>
              <label v-for="field in performanceFields" :key="field[0]">{{ field[1] }}<textarea v-model="draft.performance[field[0]]" rows="2" /></label>
              <label v-for="field in blockingFields" :key="field[0]">{{ field[1] }}<textarea v-model="draft.blocking[field[0]]" rows="2" /></label>
            </div>
            <h3>镜头设计卡</h3>
            <button v-if="!draft.camera.design" type="button" @click="draft.camera.design = Object.fromEntries([...designFields.map(field => [field[0], '']), ['invariants', []], ['acceptance', []]]); dirty = true">添加镜头设计</button>
            <div v-else class="fieldGrid">
              <label v-for="field in designFields" :key="field[0]">{{ field[1] }}<textarea v-model="draft.camera.design[field[0]]" @input="dirty = true" /></label>
              <label v-for="field in [['invariants', '保持不变（每行一项）'], ['acceptance', '观看验收（每行一项）']]" :key="field[0]">{{ field[1] }}<textarea :value="draft.camera.design[field[0]].join('\n')" @input="draft.camera.design[field[0]] = ($event.target as HTMLTextAreaElement).value.split('\n'); dirty = true" /></label>
            </div>
            <h3>真实感规格</h3>
            <div class="fieldGrid"><label v-for="field in realismFields" :key="field[0]">{{ field[1] }}<textarea v-model="draft.realism[field[0]]" rows="3" @input="dirty = true" /><small>{{ field[2] }}</small></label></div>
            <h3>原尺寸材质检查区域</h3>
            <label><input :checked="!!draft.inspectionRegion" type="checkbox" @change="draft.inspectionRegion = ($event.target as HTMLInputElement).checked ? { x: 0.25, y: 0.25, width: 0.5, height: 0.5, unit: 'normalized' } : null; dirty = true" />指定脸部或材质区域（0–1），辅助检查会附加原尺寸局部图</label>
            <imageRegion v-if="draft.inspectionRegion && inspectionImage" v-model="draft.inspectionRegion" :src="mediaUrl(inspectionImage.url)" label="检查区域" :disabled="busy" @update:modelValue="dirty = true" />
            <p v-else-if="draft.inspectionRegion">请先选择或生成关键帧，再框选检查区域。</p>
            <h3>出场资产</h3>
            <p v-if="looksLoading" role="status">正在读取待保存的镜头造型…</p>
            <p v-if="looksError" role="alert">{{ looksError }}</p>
            <div class="checkList">
              <div v-for="item in assets.filter(asset => !asset.attributes?.characterLook || draft.assetIds.includes(asset.id))" :key="item.id">
                <label><input v-model="draft.assetIds" type="checkbox" :value="item.id" @change="changeShotAsset(item.id)" />{{ item.name }} · {{ item.approvalStatus === 'approved' ? '已批准' : '草稿' }}</label>
                <template v-if="item.type === 'Character' && (draft.visibleAssetIds ?? draft.assetIds).includes(item.id)">
                  <characterLook v-if="resolvedLooks[item.id]" :name="resolvedLooks[item.id]!.name" :imageUrl="lookImage(resolvedLooks[item.id]!.referenceMediaId)" :detail="lookSources[resolvedLooks[item.id]!.source] + (lookPending(item.id) ? ' · 待保存' : '')" />
                  <label v-if="characterLooks(item.id).length && (draft.sceneId || draft.source?.sceneId)">本场造型<select :value="sceneLookId(item.id)" @change="run(() => saveSceneLook(item.id, ($event.target as HTMLSelectElement).value))"><option value="">未指定</option><option v-for="look in characterLooks(item.id)" :key="look.id" :value="look.id">{{ look.name }}</option></select></label>
                  <label v-if="characterLooks(item.id).length">本镜造型<select :value="draft.wardrobeByCharacter?.[item.id] === null ? 'original' : draft.wardrobeByCharacter?.[item.id] || ''" @change="selectShotLook(item.id, ($event.target as HTMLSelectElement).value)"><option value="">沿用本场或接戏造型</option><option value="original">角色原始定装</option><option v-for="look in characterLooks(item.id)" :key="look.id" :value="look.id">{{ look.name }}</option></select></label>
                  <template v-if="resolvedLooks[item.id]">
                    <small v-if="resolvedLooks[item.id]!.wearNote">镜头起始穿着 · {{ resolvedLooks[item.id]!.wearNote }}</small>
                    <label>镜尾穿着状态<input :value="wearState(item.id)" @input="setWearState(item.id, ($event.target as HTMLInputElement).value)" /></label>
                  </template>
                </template>
                <label v-if="draft.assetIds.includes(item.id)"><input type="checkbox" :checked="(draft.visibleAssetIds ?? draft.assetIds).includes(item.id)" @change="setAssetVisibility(item.id, ($event.target as HTMLInputElement).checked)" />出镜</label>
                <label v-if="(draft.visibleAssetIds ?? draft.assetIds).includes(item.id)"><input type="checkbox" :checked="draft.initiallyHiddenAssetIds?.includes(item.id)" @change="setLaterAppearance(item.id, ($event.target as HTMLInputElement).checked)" />稍后入画</label>
              </div>
            </div>
            <div class="fieldGrid" @change="dirty = true"><label>轴线侧<select v-model="draft.camera.side"><option value="none">未指定</option><option value="A">A 侧</option><option value="B">B 侧</option></select></label><label>画面运动方向<select v-model="draft.camera.screenDirection"><option value="none">无</option><option value="left">向左</option><option value="right">向右</option></select></label><label>光向坐标<select v-model="draft.lighting.directionSpace"><option value="screen">画面坐标</option><option value="world">场景固定坐标</option></select></label><label>主光方向<select v-model="draft.lighting.keyDirection"><option v-for="value in ['none', 'left', 'right', 'front', 'back', 'top']" :key="value">{{ value }}</option></select></label></div>
            <button type="button" @click="run(saveShot)">{{ dirty ? '保存镜头规格' : '镜头规格已保存' }}</button>
            <h3>参考用途</h3>
            <div class="fieldGrid">
              <label>上传参考媒体<input type="file" accept="image/png,image/jpeg,image/webp,video/mp4,video/webm,audio/mpeg,audio/wav" @change="run(() => uploadReference($event))" /></label>
              <label>项目参考<select v-model="binding.referenceId"><option value="">选择参考</option><option v-for="item in references" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
              <label>用于控制什么<select v-model="binding.role"><option v-for="item in roles" :key="item[0]" :value="item[0]">{{ item[1] }}</option></select></label>
              <label>约束级别<select v-model="binding.lockLevel"><option value="LOCK">锁定</option><option value="CONTROL">受控</option><option value="ALLOW">允许变化</option><option value="RANDOM">随机</option></select></label>
              <label>意图权重<input v-model.number="binding.weight" type="number" min="0" max="1" step="0.1" /></label>
            </div>
            <label><input v-model="cropEnabled" type="checkbox" :disabled="!selectedReference?.media?.mime.startsWith('image/')" />裁切图像参考（原图归一化坐标 0–1）</label>
            <imageRegion v-if="cropEnabled && selectedReference?.media" v-model="referenceCrop" :src="mediaUrl(selectedReference.media.url)" label="参考裁剪" :disabled="busy" />
            <button type="button" :disabled="!binding.referenceId" @click="run(bindReference)">绑定到镜头</button>
            <p v-if="detail?.heroKeyframeId || detail?.approvedTakeId" class="reviewHint">参考用途改变后，已有素材会保留，采用前须按新约束重新检查。</p>
            <ul class="bindingList"><li v-for="item in detail?.bindings" :key="item.id"><strong>{{ references.find(ref => ref.id === item.referenceId)?.name }}</strong><span>{{ roles.find(role => role[0] === item.role)?.[1] ?? item.role }} · {{ item.lockLevel }} · 权重 {{ item.weight }}</span><span v-if="item.crop">已裁切参考</span><button type="button" @click="run(() => removeBinding(item))">解除绑定</button></li></ul>
          </template>
          <template v-if="draft && ['generate', 'batch'].includes(section)">
            <h3>按已保存的镜头规格生成</h3>
            <p>关键帧经检查选为主帧后，再生成视频。每次提交创建一个持久任务，保留全部候选。</p>
            <section v-if="localRepair && section === 'generate'" class="localRepair">
              <h3>局部修改 · 原版本 {{ localRepair.keyframeId.slice(-5) }}</h3>
              <img v-if="repairSource?.media" class="outputPreview" :src="mediaUrl(repairSource.media.url)" alt="局部修改原图" />
              <p>以原图为唯一图片输入，保持原画幅，结果进入新候选。当前模型采用无蒙版参考编辑，区域外仍可能变化，须对照原图检查。</p>
              <div class="fieldGrid">
                <label>修改类型<select v-model="localRepair.kind"><option value="">选择修改类型</option><option value="face_artifact">面部结构</option><option value="hand_artifact">手部结构</option><option value="anatomy_failure">肢体与关节</option><option value="plastic_surface">皮肤、材质或商品表面</option></select></label>
                <label>对应出镜资产（选填）<select v-model="repairAssetId"><option value="">不指定资产</option><option v-for="item in shotAssets.filter(asset => (draft.visibleAssetIds ?? draft.assetIds).includes(asset.id))" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
              </div>
              <label>实际对象与部位<textarea v-model="localRepair.target.region" maxlength="500" rows="2" /></label>
              <label>具体修改要求<textarea v-model="localRepair.note" maxlength="2000" rows="3" /></label>
              <button type="button" @click="localRepair = null">退出局部修改</button>
            </section>
            <div class="fieldGrid">
              <label>生成类型<select v-model="kind" :disabled="!!localRepair && section === 'generate'"><option value="image">图片关键帧</option><option value="video">视频 Take</option></select></label>
              <label v-if="canManageModels()">模型<select v-model="modelKey"><option value="">选择已接入的模型</option><option v-for="item in availableModels" :key="keyOf(item)" :value="keyOf(item)">{{ item.providerLabel }} · {{ item.label }}</option></select></label>
              <span v-else>平台默认模型：{{ selectedModel?.label ?? "等待管理员设置" }}</span>
              <label v-if="kind === 'video'">模式<select v-model="modeKey"><option value="">选择模式</option><option v-for="mode in modes" :key="JSON.stringify(mode)" :value="JSON.stringify(mode)">{{ modeLabel(mode) }}</option></select></label>
              <label v-if="kind === 'video'">分辨率<select v-model="resolution"><option value="">选择分辨率</option><option v-for="value in resolutions" :key="value">{{ value }}</option></select></label>
              <label v-if="kind === 'video'">生成时长（含剪辑余量）<select v-model.number="duration"><option v-for="value in durations" :key="value" :value="value">{{ value }} 秒</option></select></label>
              <label v-if="kind === 'video' && selectedModel?.audio === 'optional'"><input v-model="generateAudio" type="checkbox" />生成声音</label>
              <span v-else-if="kind === 'video' && selectedModel?.audio === true">此模型不提供音频开关</span>
              <span v-else-if="kind === 'video' && selectedModel">此模型未提供音频生成</span>
              <label v-if="kind === 'image' && selectedModel?.imageSizes?.length">尺寸<select v-model="size"><option v-for="value in selectedModel.imageSizes" :key="value">{{ value }}</option></select></label>
              <label v-if="!localRepair || section !== 'generate'">画幅<select v-model="ratio"><option v-for="value in selectedModel?.cameraTrajectory ? ['20:11'] : selectedModel?.imageRatios?.length ? selectedModel.imageRatios : ['16:9', '9:16', '1:1']" :key="value">{{ value }}</option></select></label>
              <template v-if="kind === 'video' && selectedModel?.cameraTrajectory">
                <label>3D 导演台导出的轨迹<input type="file" accept="application/json,.json" @change="run(() => loadTrajectory($event))" /></label>
                <label v-if="cameraTrajectory">平移尺度<input v-model.number="cameraTrajectory.translationScale" type="number" min="0.0001" max="100" step="0.01" /></label>
                <label><input v-model="imageAndCameraOnly" type="checkbox" />使用图像与相机轨迹生成；已校准尺度，逐请求文字表演指令和音频不受支持</label>
              </template>
            </div>
            <button v-if="section === 'generate'" type="button" :disabled="!modelKey && !canSetUpModel" @click="run(canSetUpModel ? setupMediaModel : compile)">检查并预览生成内容</button>
            <div v-if="preview && section === 'generate'" class="generationPreview">
              <p>{{ preview.request.providerId }} / {{ preview.request.modelId }} · 实际画幅 {{ preview.request.ratio }} · {{ preview.request.size || preview.request.resolution }}</p>
              <p v-for="warning in preview.compiled.warnings" :key="warning" class="attention">{{ warning }}</p>
              <p v-for="item in preview.compiled.degradations" :key="item.role" class="attention">{{ item.role }}：{{ item.strategy }}</p>
              <div v-for="(look, id) in preview?.compiled?.resolvedLooks" :key="id">
                <characterLook :name="(assets.find(item => item.id === id)?.name ?? '') + ' · ' + look.name" :imageUrl="lookImage(look.referenceMediaId)" :detail="lookSources[look.source as keyof typeof lookSources]" />
              </div>
              <div class="sentReferences"><figure v-for="item in compiledMedia" :key="item.id"><img v-if="item.mime.startsWith('image/')" :src="mediaUrl(item.url)" :alt="item.role + ' 实际发送参考'" /><video v-else-if="item.mime.startsWith('video/')" :src="mediaUrl(item.url)" controls preload="metadata" /><audio v-else :src="mediaUrl(item.url)" controls /><figcaption>{{ item.role }} · {{ item.id }}</figcaption></figure></div>
              <details><summary>查看实际发送的镜头规格与参考</summary><pre>{{ preview.compiled.prompt }}</pre></details>
              <label><input v-model="asBatch" type="checkbox" />本次生成登记为抽卡批次，完成后在「检查与采用」页对比并选出定妆图</label>
              <label v-if="asBatch && compatibleBatches.length">加入已有批次<select v-model="batchId"><option value="">新建批次</option><option v-for="item in compatibleBatches" :key="item.id" :value="item.id">{{ item.kind === 'image' ? '关键帧' : '视频' }}批次 · {{ item.count }} 张 · {{ item.id.slice(-5) }}</option></select></label>
              <label v-if="asBatch && draft.assetIds?.length && !batchId">绑定资产（选出后成为该资产定妆参考）<select v-model="batchAssetId"><option value="">不绑定</option><option v-for="item in shotAssets" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
              <p>供应商费用未知，按你接入的模型实际计费。提交后可在下方停止。</p>
              <button type="button" @click="run(generate)">提交一次生成</button>
            </div>
            <ul v-if="section === 'generate'" class="jobList"><li v-for="job in jobs" :key="job.id"><span>{{ job.kind === 'image' ? '关键帧' : '视频' }} · {{ job.status }}<small v-if="job.error">{{ job.error }}</small></span><button v-if="['QUEUED', 'RUNNING'].includes(job.status)" type="button" @click="run(() => cancelJob(job.id))">停止</button></li></ul>
          </template>
          <template v-if="detail && section === 'review'">
            <h3>实际输出与版本</h3>
            <p v-if="!versions.length" class="reviewHint">这个镜头还没有生成结果，先到「生成」页生成关键帧。</p>
            <p v-else-if="detail.approvedTakeId && !target" class="statusMessage">这个镜头的 Take 已批准。</p>
            <button v-if="detail.approvedTakeId && nextPendingShot" type="button" @click="run(() => selectShot(nextPendingShot!.id))">下一个待处理镜头：{{ nextPendingShot.ord + 1 }} · {{ nextPendingShot.title }}</button>
            <div class="versionList"><button v-for="item in versions" :key="item.id" type="button" :aria-pressed="targetId === item.id" @click="selectVersion(item)"><img v-if="item.media?.mime.startsWith('image/')" :src="mediaUrl(item.media.url)" alt="" loading="lazy" /><span>{{ item.type === 'keyframe' ? '关键帧' : 'Take' }} · {{ versionLabel(item) }} · {{ item.id.slice(-5) }}</span><small>{{ item.modelId || '已有素材' }} · {{ item.createdAt }}</small></button></div>
            <template v-if="target">
              <productionCompare ref="comparePanel" :shotId="shotId" :target="target" :versions="versions" :notes="detail.directorNotes ?? []" :label="versionLabel" :request="request" @saved="run(refreshResults)" @reviewNote="useDirectorNote" @repairNote="entry => run(() => startRepair(entry.targetId, entry))" />
              <button v-if="target.type === 'keyframe' && target.media" type="button" @click="run(() => startRepair(target.id))">以此版本局部修改</button>
              <p>{{ qualityLabel }} · {{ target.basicQuality?.status === "checked" ? "基础检测已完成" : target.basicQuality?.status === "error" ? "基础检测未完成：" + target.basicQuality.error : "基础检测待完成" }}</p>
              <p v-if="target.basicQuality?.status === 'checked'">{{ target.basicQuality.width }}×{{ target.basicQuality.height }} · {{ target.basicQuality.duration ?? "静帧" }} 秒；基础检测不代表画面或口型已通过。</p>
              <p v-if="target.basicQuality?.blackSegments?.length">检测到持续黑场，需核对是否为有意设计。</p>
              <button type="button" @click="run(basicReview)">基础检测（复用已有结果）</button>
              <p v-if="targetReports[0]?.current">当前素材与规格的检查可复用，无需重新勾选。</p>
              <p v-else-if="targetReports.length" class="attention" role="status">规格、参考或上下文已变化，旧检查不能复用；原素材保留，请重新检查后采用。</p>
              <p v-if="target.type === 'take' && target.keyframeId && target.keyframeId !== detail.heroKeyframeId" class="attention">该视频来自另一版主帧，请核对当前角色、构图与接戏。</p>
              <p v-if="speechReviewRequired">需看听区间：{{ qualityPlan.speechRanges.map(range => range.start + "–" + range.end + " 秒").join("、") }}</p>
              <label v-if="canManageModels()">检查模型<select v-model="visionModelKey"><option value="">选择支持图片输入的模型</option><option v-for="item in visualModels" :key="keyOf(item)" :value="keyOf(item)">{{ item.providerLabel }} · {{ item.label }}</option></select></label><button type="button" :disabled="!visionModelKey" @click="run(autoReview)">视觉模型辅助检查</button>
              <p>辅助检查可能产生模型费用。普通镜头采样 3 帧，重点镜头采样 8 帧，物体交互最多补 6 帧；相同素材与规格复用已完成的检查。采样不能证明声音与口型同步。</p>
              <p class="reviewHint">确认前请对照画面看：{{ reviewFields.map(field => field[1]).join("、") }}{{ qualityPlan.fullPlayback ? "；复杂动作请完整播放一遍" : "；集中预览一次即可" }}。</p>
              <label v-for="field in reviewFields" :key="field[0]"><input v-model="reviewedFields" type="checkbox" :value="field[0]" />已检查 {{ field[1] }}</label>
              <template v-for="technique in qualityPlan.techniques" :key="technique.id">
                <p>{{ technique.label }}：{{ technique.criterion }}</p>
                <template v-if="target.type === 'take' && techniqueReviews[technique.id]">
                  <label>技法执行<select v-model="techniqueReviews[technique.id].verdict"><option value="unverified">未验证</option><option value="pass">实际检查通过</option><option value="revise">需要返修</option></select></label>
                  <label>实际时间点与画面依据<textarea v-model="techniqueReviews[technique.id].note" rows="2" /></label>
                </template>
              </template>
              <label v-if="qualityPlan.fullPlayback"><input v-model="fullPlayback" type="checkbox" />已完整播放，检查肢体增减、遮挡、手物接触及动作收势</label>
              <template v-for="checkpoint in qualityPlan.motionPlan?.checkpoints ?? []" :key="checkpoint.id">
                <p>{{ checkpoint.start }}–{{ checkpoint.end }} 秒：{{ checkpoint.criterion }}</p>
                <template v-if="motionReviews[checkpoint.id]">
                  <label>动作与衔接<select v-model="motionReviews[checkpoint.id].verdict"><option value="unverified">未验证</option><option value="pass">实际检查通过</option><option value="revise">需要返修</option></select></label>
                  <label>实际时间点与观察<textarea v-model="motionReviews[checkpoint.id].note" rows="2" /></label>
                </template>
              </template>
              <template v-if="target.type === 'take' && speechReviewRequired">
                <label><input v-model="speechChecked" type="checkbox" />已看听以上全部发声区间，实际对白或歌词与采用声音一致</label>
                <label v-if="needsLipSync(detail)"><input v-model="lipSyncChecked" type="checkbox" />已核对可见口型与发声逐字匹配</label>
                <label>声音与口型检查依据<textarea v-model="speechNote" rows="2" /></label>
              </template>
              <label v-for="finding in priorFindings" :key="finding.kind"><input v-model="dismissedKinds" type="checkbox" :value="finding.kind" />复核后排除此告警：{{ finding.cause }}（须在说明中记录依据）</label>
              <div class="fieldGrid"><label>发现的问题<select v-model="observation"><option value="">没有发现问题</option><option v-for="item in observationKinds" :key="item[0]" :value="item[0]">{{ item[1] }}</option></select></label></div>
              <label class="fullField">{{ observation ? "看到的具体情况（必填）" : "补充说明（选填）" }}<textarea ref="reviewNoteInput" v-model="reviewNote" rows="2" /></label>
              <template v-if="target.type === 'take'">
                <h3>片段结束时的实际状态</h3>
                <p class="reviewHint">已按镜头规格预填，只改与画面不符的地方；批准后下一镜继承这些记录。</p>
                <div class="fieldGrid"><label v-for="item in shotAssets" :key="item.id">{{ item.name }}<textarea v-model="stateNotes[item.id]" rows="2" /></label></div>
              </template>
              <button v-if="observation || techniqueNeedsRevision || motionNeedsRevision" type="button" :disabled="(!reviewNote.trim() && !techniqueNeedsRevision && !motionNeedsRevision) || !techniqueProblemsComplete || !motionProblemsComplete" @click="run(saveReview)">记录问题</button>
              <button v-else type="button" :disabled="!techniqueChecksComplete || !motionChecksComplete || !reviewFields.every(field => reviewedFields.includes(field[0])) || (target.type === 'take' && ((qualityPlan.fullPlayback && !fullPlayback) || speechReviewRequired && (!speechChecked || needsLipSync(detail) && !lipSyncChecked || speechNote.trim().length < 10)))" @click="run(confirmVersion)">{{ target.type === "keyframe" ? "看过画面，选为主关键帧" : "已检查，批准此 Take" }}</button>
              <article v-for="report in targetReports" :key="report.id" class="reviewReport"><strong>{{ report.score === null ? report.evidence?.vision?.used ? '辅助检查已完成 · 待实际复核' : '检查未完成' : '已记录检查' }}</strong><p>{{ report.evidence?.note }}</p><p v-if="report.evidence?.vision?.reason">{{ report.evidence.vision.reason }}</p><p v-for="(item, index) in report.evidence?.vision?.uncertainties ?? []" :key="index">待核实：{{ item.note }}（证据不足，未记为确定缺陷）</p><p v-for="(finding, index) in report.findings" :key="index">{{ finding.cause }}：{{ finding.note }}<br />修复：{{ finding.detail }}</p></article>
            </template>
            <template v-if="candidatePool.length">
              <h3>抽卡批次对比</h3>
              <p class="reviewHint">同一批提示词的产物并排比较：打分后选出定妆图，后续镜头默认沿用该参考，抽卡成本才回得来。</p>
              <div class="candidateGrid">
                <figure v-for="item in candidatePool" :key="item.id" :class="{ promoted: item.status === 'promoted' }">
                  <img v-if="item.media?.mime.startsWith('image/')" :src="mediaUrl(item.media.url)" :alt="`候选 ${item.id.slice(-5)}`" />
                  <video v-else-if="item.media?.mime.startsWith('video/')" :src="mediaUrl(item.media.url)" controls preload="metadata" />
                  <figcaption>{{ item.id.slice(-5) }} · {{ statusLabel(item.status) }}<template v-if="item.scores?.overall != null"> · {{ item.scores.overall }} 分</template></figcaption>
                  <div class="candidateActions">
                    <input v-model.number="candidateScores[item.id]" type="number" min="0" max="100" placeholder="分" :disabled="item.status === 'promoted'" />
                    <button type="button" :disabled="item.status === 'promoted' || candidateScores[item.id] == null" @click="run(() => scoreOne(item))">打分</button>
                    <button v-if="item.assetId && item.media?.mime.startsWith('image/')" type="button" :disabled="item.status === 'promoted'" @click="run(() => promoteOne(item))">采用为定妆图</button>
                  </div>
                </figure>
              </div>
            </template>
          </template>
        </template>
        <productionEdit ref="editPanel" v-show="section === 'edit'" :directory="directory" :sequences="sequences" :shots="shots" :references="references" :request="request" />
        <musicTimeline ref="musicPanel" v-show="section === 'music'" :directory="directory" :references="references" :shots="sequenceShots" :shot="draft" :active="visible && section === 'music'" @select="id => run(() => selectShot(id))" @upload="event => run(async () => { await uploadReference(event); references = await request(`/projects/${projectId}/references`); })" @bind="value => run(async () => { draft.musicVideo = value; dirty = true; await saveShot(); })" @assemble="run(assembleMusic)" />
      </fieldset>
      <productionBatch v-if="projectId" v-show="section === 'batch'" :directory="directory" :projectId="projectId" :shots="sequenceShots" :assets="assets" :active="visible && section === 'batch'" :disabled="busy" :settingsKey="JSON.stringify([kind, modelKey, modeKey, resolution, size, ratio, generateAudio])" :prepare="prepareBatch" :request="request" @working="batchBusy = $event" @review="id => openShot(id, 'review')" />
    </div>
  </el-drawer>
</template>

<script setup lang="ts">
import { computed, inject, nextTick, onScopeDispose, ref, toRaw, watch } from "vue";
import shotOverview from "./shotOverview.vue";
import productionBatch from "./productionBatch.vue";
import productionCompare from "./productionCompare.vue";
import imageRegion from "./imageRegion.vue";
import musicTimeline from "./musicTimeline.vue";
import { useWorkspaceStore } from "@/stores/workspace";
import productionEdit from "./productionEdit.vue";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import type { CanvasContext } from "@toonflow/tool-canvas/runtime";
const editPanel = ref<InstanceType<typeof productionEdit>>();
const musicPanel = ref<InstanceType<typeof musicTimeline>>();
const getCanvas = inject<() => CanvasContext | undefined>("canvas");
const focusShot = inject<(id: string, title: string, create?: boolean) => Promise<boolean>>("focusProductionShot");
const workspaceStore = useWorkspaceStore();
const missingCanvasShot = ref<{ id: string; title: string }>();
import { ElMessageBox } from "element-plus";
import { canManageModels } from "@/lib/session";
import characterLook from "@/components/characterLook.vue";
import { lookSources, useShotLooks } from "@/lib/shotLooks";
import characterPicker from "@/components/characterPicker.vue";
import type { CharacterSelection } from "@/lib/characterAssets";
import type { MediaModel } from "@toonflow/tools-scaffold/runtime";
import { cameraTrajectorySchema, type CameraTrajectory } from "@toonflow/tools-scaffold/runtime";
import { needsLipSync, qualityReviewPlan } from "@toonflow/tool-media-generation/runtime";
const visible = defineModel<boolean>({ default: false });
const props = defineProps<{ projectId?: string; directory: string }>();
const projectId = props.projectId;
const emit = defineEmits<{ generateCharacter: [assetId: string, characterId?: string] }>();
const section = ref("overview"), busy = ref(false), error = ref(""), message = ref("");
const batchBusy = ref(false), projectMedia = ref<any[]>([]), mediaFilter = ref("");
const mediaVersionLabel = (status: string) => ({ variant: "关键帧候选", candidate: "视频候选", hero: "当前主帧", approved: "已批准", superseded: "历史版本", rejected: "未采用" }[status] ?? status);
const selectedCharacters = ref<CharacterSelection[]>([]), castingBusy = ref(false);
const castingPicker = ref<InstanceType<typeof characterPicker>>();
const controller = new AbortController();
let pollTimer: ReturnType<typeof setTimeout> | undefined;
onScopeDispose(() => { controller.abort(); clearTimeout(pollTimer); clearInterval(watchTimer); });
const tabs = [{ id: "overview", label: "镜头总览" }, { id: "world", label: "世界与影调" }, { id: "assets", label: "资产库" }, { id: "shot", label: "镜头规格" }, { id: "generate", label: "生成" }, { id: "batch", label: "批量制作" }, { id: "media", label: "素材与历史" }, { id: "review", label: "检查与采用" }, { id: "music", label: "音乐与镜头" }, { id: "edit", label: "剪辑与衔接" }];
const worldFields = [["era", "年代"], ["locationLogic", "地点与空间逻辑"], ["architecture", "建筑"], ["weather", "天气"], ["time", "时间"], ["material", "环境材质"], ["physics", "物理规则"], ["realism", "影像媒介（摄影写实、动画等）"]];
const lookFields = [["contrast", "对比"], ["saturation", "饱和度"], ["skinTone", "肤色"], ["highlightRolloff", "高光滚降"], ["shadowBehavior", "暗部表现"], ["lensCharacter", "镜头特性"], ["texture", "纹理"], ["sharpnessPhilosophy", "锐度策略"]];
const cameraFields = [["shotSize", "景别"], ["position", "机位"], ["focus", "焦点"], ["depth", "景深"], ["motion", "摄影机运动"], ["motivation", "运镜动机"], ["axisCrossing", "越轴动机（没有则留空）"]];
const designFields = [["technique", "技术"], ["purpose", "叙事目的"], ["start", "起始状态"], ["end", "结束状态"], ["subjectPath", "主体路线"], ["cameraPath", "相机路线"], ["timing", "动作、对白与停顿预算"], ["cut", "出入剪点"], ["fallback", "能力不足时的替代"]];
const lightingFields = [["worldSource", "光源在场景中的固定位置"], ["motivatedLight", "光源依据"], ["key", "主光方向与软硬"], ["fill", "补光"], ["negativeFill", "负补光"], ["exposure", "曝光主体与策略"], ["colorTemp", "色温"]];
const performanceFields = [["emotion", "情绪"], ["eyeline", "视线"], ["lookTarget", "注视对象"], ["gesture", "表演动作"], ["timing", "表演节拍"]];
const blockingFields = [["foreground", "前景"], ["midground", "人物走位与中景"], ["background", "背景"]];
const realismFields = [["surface", "表面材质", "逐项说明皮肤、头发、布料或物体的纹理与反光，避免统一磨皮。"], ["imaging", "成像", "曝光、高光、暗部、焦平面与光学表现。"], ["world", "空间与物理", "比例、接触、遮挡与物体恒常。"], ["motion", "运动", "动作起止、重心、受力、惯性与次级运动；视频必填。"], ["cinematic", "电影语言", "表演、调度、镜头职责与剪辑衔接。"]];
const functions = [["Establish", "建立"], ["Reveal", "揭示"], ["Reaction", "反应"], ["Contrast", "对比"], ["Transition", "过渡"], ["Match", "匹配"], ["Rhythm", "节奏"]];
const assetTypes = [["Character", "人物"], ["Environment", "场景"], ["Wardrobe", "服装"], ["Prop", "道具"], ["Product", "产品"], ["Vehicle", "车辆"]];
const personaAxes = [
  { key: "bearing", label: "气质", poles: [["poised", "沉稳"], ["liveliness", "灵动"]] },
  { key: "gaze", label: "观感", poles: [["striking", "抓眼"], ["enduring", "耐看"]] },
  { key: "focus", label: "状态", poles: [["focused", "聚焦"], ["relaxed", "松弛"]] },
  { key: "rapport", label: "距离", poles: [["distant", "疏远"], ["familiar", "亲近"]] },
] as const;
const personaLabel: Record<string, string> = { poised: "沉稳", liveliness: "灵动", striking: "抓眼", enduring: "耐看", focused: "聚焦", relaxed: "松弛", distant: "疏远", familiar: "亲近" };
const hasPersonaTags = (tags: any) => !!tags && Object.values(tags).some(Boolean);
const personaSummary = (tags: any) => Object.values(tags ?? {}).filter(Boolean).map(v => personaLabel[v as string] ?? v).join(" / ");
const assetTypeLabel = (type: string) => assetTypes.find(item => item[0] === type)?.[1] ?? type;
const assetTypeTabs = [...assetTypes, ["", "全部"]];
const assetTypeFilter = ref("Character");
const filteredProjectAssets = computed(() => assets.value.filter(item => !assetTypeFilter.value || item.type === assetTypeFilter.value));
async function selectAssetType(type: string) {
  assetTypeFilter.value = type;
  libraryFilter.value.type = type;
  await searchLibraryAssets();
}
const libraryAssets = ref<any[]>([]), librarySearched = ref(false), librarySourceVersions = ref(new Map<string, number>());
const libraryFilter = ref<Record<string, string>>({ type: "Character", q: "", favorite: "", bearing: "", gaze: "", focus: "", rapport: "" });
const asBatch = ref(false), batchId = ref(""), batchAssetId = ref(""), candidateBatches = ref<any[]>([]);
const candidatePool = ref<any[]>([]), candidateScores = ref<Record<string, number | null>>({});
const statusLabel = (status: string) => ({ candidate: "待评", promoted: "已采用", rejected: "落选" }[status] ?? status);
const roles = [["IDENTITY", "身份"], ["GEOMETRY", "几何"], ["WARDROBE", "服装"], ["ENVIRONMENT", "场景"], ["COMPOSITION", "构图"], ["LIGHTING", "光线"], ["LOOK", "影调"], ["END_FRAME", "尾帧"], ["PERFORMANCE", "表演视频"], ["CAMERA_MOTION", "运镜视频"], ["AUDIO", "音频"]];
const observationKinds = [["anatomy_failure", "多肢、身体结构或遮挡错误"], ["wardrobe_drift", "服装或商品形状漂移"], ["plastic_surface", "塑料材质或磨皮"], ["imaging_failure", "曝光或光学不可信"], ["temporal_drift", "视频身份或材质漂移"], ["performance_failure", "表演或运镜不可信"], ["motion_physics", "动作受力或接触错误"], ["scene_structure", "场景结构错误"], ["identity_drift", "身份漂移"], ["hand_artifact", "手部错误"], ["face_artifact", "面部错误"], ["color_shift", "色差"]];
const world = ref<Record<string, any>>({}), look = ref<Record<string, any>>({}), worldDirty = ref(false);
const assets = ref<any[]>([]), shots = ref<any[]>([]), sequences = ref<any[]>([]), references = ref<any[]>([]);
const importedCharacterIds = computed(() => libraryAssets.value.filter(entry => assets.value.some(asset => asset.id === entry.sourceAssetId || asset.attributes?.importedFrom === entry.id)).map(entry => entry.id));
const editingAsset = ref(""), assetVersions = ref<any[]>([]);
const assetAudioReference = ref(""), assetAudioBindings = ref<any[]>([]);
const emptyPersona = () => ({ bearing: "", gaze: "", focus: "", rapport: "" });
const asset = ref({ type: "Character", wornBy: "", identityDescription: "", defaultCostume: "", name: "", description: "", invariants: "", speech: "", behavior: "", authoritativeReference: "", referenceMediaIds: [] as string[], personaTags: emptyPersona() });
let savedAsset = JSON.stringify(asset.value);
const assetImages = ref<any[]>([]);
const assetEditor = ref<HTMLDetailsElement>();
const assetPortraits = computed(() => Object.fromEntries(assetImages.value.map(image => [image.id, image.url])));
const assetImage = computed(() => assetImages.value.find(image => image.id === asset.value.authoritativeReference));
let assetDetails: any = {};
let pendingRequestId = "";
const binding = ref({ referenceId: "", role: "IDENTITY", lockLevel: "LOCK", weight: 1 });
const cropEnabled = ref(false), referenceCrop = ref({ x: 0, y: 0, width: 1, height: 1, unit: "normalized" });
const selectedReference = computed(() => references.value.find(item => item.id === binding.value.referenceId));
watch(() => binding.value.referenceId, () => { cropEnabled.value = false; referenceCrop.value = { x: 0, y: 0, width: 1, height: 1, unit: "normalized" }; });
const compiledMedia = ref<any[]>([]);
let baseUpdatedAt: string | undefined;
const shotId = ref(""), draft = ref<any>(null), detail = ref<any>(null), dirty = ref(false);
const sequenceId = ref("");
const sequenceShots = computed(() => shots.value.filter(item => item.sequenceId === sequenceId.value).sort((left, right) => left.ord - right.ord));
const continuityShots = computed(() => {
  const sequence = sequences.value.find(item => item.id === draft.value?.sequenceId);
  return shots.value.filter(item => item.sequenceId === sequence?.id ? item.ord < draft.value.ord
    : sequences.value.find(value => value.id === item.sequenceId)?.ord < sequence?.ord);
});
const kind = ref("image"), modelKey = ref(""), modeKey = ref(""), resolution = ref(""), duration = ref(0), size = ref("");
const ratios = ref<Record<string, string>>({ image: "", video: "" });
const ratio = computed({ get: () => ratios.value[kind.value] ?? "", set: value => { ratios.value[kind.value] = value; } });
const visualModels = ref<any[]>([]), visionModelKey = ref("");
const models = ref<MediaModel[]>([]), preview = ref<any>(null), jobs = ref<any[]>([]);
const compatibleBatches = computed(() => candidateBatches.value.filter(item => item.shotId === shotId.value && item.kind === kind.value && item.promptFingerprint === preview.value?.fingerprint));
watch(compatibleBatches, items => { if (!items.some(item => item.id === batchId.value)) batchId.value = ""; });
watch(shotId, () => { asBatch.value = false; batchId.value = ""; batchAssetId.value = ""; });
const cameraTrajectory = ref<CameraTrajectory>();
const imageAndCameraOnly = ref(false);
const stateNotes = ref<Record<string, string>>({});
const shotAssets = computed(() => {
  const shot = detail.value;
  const ids = new Set<string>(shot?.assetIds);
  for (const id of shot?.visibleAssetIds ?? shot?.assetIds ?? []) {
    const lookId = shot.state?.start?.characters?.[id]?.wardrobeId;
    if (lookId) ids.add(lookId);
  }
  return assets.value.filter(item => ids.has(item.id));
});
const targetId = ref(""), reviewNote = ref(""), observation = ref("");
const comparePanel = ref<InstanceType<typeof productionCompare>>();
const reviewNoteInput = ref<HTMLTextAreaElement>();
const reviewedFields = ref<string[]>([]), dismissedKinds = ref<string[]>([]), fullPlayback = ref(false);
const techniqueReviews = ref<Record<string, { verdict: string; note: string }>>({});
const motionReviews = ref<Record<string, { verdict: string; note: string }>>({});
const speechChecked = ref(false), lipSyncChecked = ref(false), speechNote = ref("");
const speechReviewRequired = computed(() => needsLipSync(detail.value ?? {}) || !!detail.value?.creativeBrief?.dialogue?.lines?.length);
const keyOf = (model: MediaModel) => JSON.stringify([model.providerId, model.modelId]);
const availableModels = computed(() => models.value.filter(model => model.type === kind.value));
const openModelSetup = inject<((focus: "media") => Promise<void>) | undefined>("openShareModelSetup", undefined);
const canSetUpModel = computed(() => !!openModelSetup && !availableModels.value.length);
const selectedModel = computed(() => availableModels.value.find(model => keyOf(model) === modelKey.value));
watch(availableModels, items => { if (!canManageModels()) modelKey.value = items[0] ? keyOf(items[0]) : ""; }, { immediate: true });
watch(visualModels, items => { if (!canManageModels()) visionModelKey.value = items[0] ? keyOf(items[0]) : ""; });
const modes = computed(() => Array.isArray(selectedModel.value?.mode) ? selectedModel.value!.mode as unknown[] : []);
const resolutions = computed(() => [...new Set(selectedModel.value?.durationResolutionMap?.flatMap(rule => rule.resolution) ?? [])]);
const durations = computed(() => [...new Set(selectedModel.value?.durationResolutionMap?.filter(rule => rule.resolution.includes(resolution.value)).flatMap(rule => rule.duration) ?? [])]);
const versions = computed(() => [...(detail.value?.keyframes ?? []).map((item: any) => ({ ...item, type: "keyframe" })), ...(detail.value?.takes ?? []).map((item: any) => ({ ...item, type: "take" }))]);
const target = computed(() => versions.value.find(item => item.id === targetId.value));
const inspectionImage = computed(() => (target.value?.type === "keyframe" ? target.value.media : null) ?? detail.value?.keyframes?.find((item: any) => item.id === detail.value.heroKeyframeId)?.media ?? detail.value?.keyframes?.[0]?.media);
const localRepair = ref<{ keyframeId: string; kind: string; target: { region: string }; note: string } | null>(null), repairAssetId = ref("");
const repairSource = computed(() => versions.value.find(item => item.id === localRepair.value?.keyframeId));
watch([localRepair, repairAssetId], () => { preview.value = null; pendingRequestId = ""; }, { deep: true });
watch(shotId, () => { localRepair.value = null; });
watch(section, value => { if (value !== "generate") localRepair.value = null; });
const targetReports = computed(() => (detail.value?.qc ?? []).filter((report: any) => report.targetId === targetId.value).reverse());
const priorFindings = computed(() => (targetReports.value[0]?.findings ?? []).filter((item: any) => !item.kind.startsWith("continuity:") && item.kind !== "speechCoverage"));
const qualityPlan = computed(() => qualityReviewPlan(detail.value ?? {}, target.value?.type ?? "keyframe"));
const techniqueNeedsRevision = computed(() => target.value?.type === "take" && Object.values(techniqueReviews.value).some(item => item.verdict === "revise"));
const techniqueNotesComplete = computed(() => target.value?.type !== "take" || qualityPlan.value.techniques.every(item => (techniqueReviews.value[item.id]?.note.trim().length ?? 0) >= 10 && techniqueReviews.value[item.id]?.verdict !== "unverified"));
const techniqueProblemsComplete = computed(() => Object.values(techniqueReviews.value).filter(item => item.verdict === "revise").every(item => item.note.trim().length >= 10));
const techniqueChecksComplete = computed(() => techniqueNotesComplete.value && !techniqueNeedsRevision.value);
const motionNeedsRevision = computed(() => Object.values(motionReviews.value).some(item => item.verdict === "revise"));
const motionProblemsComplete = computed(() => Object.values(motionReviews.value).filter(item => item.verdict === "revise").every(item => item.note.trim().length >= 10));
const motionChecksComplete = computed(() => (qualityPlan.value.motionPlan?.checkpoints ?? []).every(item => motionReviews.value[item.id]?.verdict === "pass" && motionReviews.value[item.id].note.trim().length >= 10));
const qualityLabel = computed(() => ({ basic: "基础检查 · 集中预览", visual: "重点画面检查", speech: "声音与口型检查" }[qualityPlan.value.tier]));
const reviewFields = computed(() => realismFields.filter(field => qualityPlan.value.checks.includes(field[0])));
const mediaUrl = (url: string) => url.startsWith("/") ? `/cloud${url}` : url;
const modeLabel = (mode: unknown) => Array.isArray(mode) ? `多参考 (${mode.join(" / ")})` : ({ singleImage: "首帧", startFrameOptional: "首帧可选", startEndRequired: "首尾帧", endFrameOptional: "首帧与可选尾帧", text: "纯文本" }[String(mode)] ?? String(mode));
const generateAudio = ref(false);
watch([kind, modelKey, modeKey, resolution, duration, size, ratio, shotId, generateAudio], () => { preview.value = null; pendingRequestId = ""; });
watch(selectedModel, model => {
  modeKey.value = ""; resolution.value = ""; size.value = model?.imageSizes?.[0] ?? "";
  if (model && !ratio.value) ratio.value = model.cameraTrajectory ? "20:11" : model.imageRatios?.[0] ?? "16:9";
});
watch([cameraTrajectory, imageAndCameraOnly], () => { preview.value = null; pendingRequestId = ""; }, { deep: true });
watch([shotId, modelKey], () => { cameraTrajectory.value = undefined; imageAndCameraOnly.value = false; });
watch(durations, values => {
  // 模型/分辨率切换时列表会暂空；保留已定时长，不把预览变成默认4秒的规格修改。
  if (!values.length || values.includes(duration.value)) return;
  const planned = draft.value?.generationDuration ?? draft.value?.duration;
  if (values.includes(planned)) duration.value = planned;
});
async function request(path: string, method = "GET", body?: unknown) {
  const response = await fetch(`/cloud${path}`, { method, signal: controller.signal, headers: { "Content-Type": "application/json", "x-milimili-csrf": "1" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new Error([typeof result.error === "string" ? result.error : result.error?.message || result.message || `请求失败 ${response.status}`, ...(Array.isArray(result.details) ? result.details.map((item: any) => `${item.path}: ${item.message}`) : [])].join("；"));
  if (method !== "GET") window.dispatchEvent(new Event("milimiliProductionUpdated"));
  return result;
}
async function run(action: () => unknown) {
  if (busy.value) return;
  busy.value = true; error.value = ""; message.value = "";
  try { await action(); } catch (cause) { if (!controller.signal.aborted && cause !== "cancel" && cause !== "close") error.value = cause instanceof Error ? cause.message : String(cause); }
  finally { busy.value = false; }
}
async function load() {
  if (!projectId) throw new Error("当前工作区尚未关联项目，请重新打开工作区");
  const files = useWorkspaceFiles(props.directory);
  const { entries } = await files.list();
  const preferences = entries.some(item => item.name === "mediaPreferences.json") ? await files.readJson<Record<string, unknown>>("mediaPreferences.json") : {};
  if (!preferences || typeof preferences !== "object" || Array.isArray(preferences)) throw new Error("项目画幅配置无效，请核对 mediaPreferences.json");
  for (const field of ["imageRatio", "videoRatio"]) {
    const value = preferences[field];
    if (value !== undefined && (typeof value !== "string" || !/^$|^[1-9]\d{0,3}:[1-9]\d{0,3}$/.test(value))) throw new Error("项目画幅配置无效，请核对 mediaPreferences.json");
  }
  ratios.value.image ||= typeof preferences.imageRatio === "string" ? preferences.imageRatio : "";
  ratios.value.video ||= typeof preferences.videoRatio === "string" ? preferences.videoRatio : "";
  const path = `/projects/${projectId}`;
  const values = await Promise.all([request(`${path}/world`), request(`${path}/looks`), request(`${path}/assets`), request(`${path}/shots`), request(`${path}/sequences`), request(`${path}/references`)]);
  [world.value, , assets.value, shots.value, sequences.value, references.value] = values;
  if (!sequences.value.some(item => item.id === sequenceId.value)) sequenceId.value = sequences.value[0]?.id ?? "";
  look.value = values[1].find((item: any) => item.scope === "project") ?? {};
  await loadProductionModels();
  await refreshAssetLibrary();
  await refreshJobs();
}
async function setupMediaModel() {
  await openModelSetup?.("media");
  await loadProductionModels();
  if (!modelKey.value && availableModels.value.length === 1) modelKey.value = keyOf(availableModels.value[0]!);
}
async function loadProductionModels() {
  const response = await fetch("/api/ai/media/models", { signal: controller.signal });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || "模型加载失败");
  models.value = result.data;
  const languageResponse = await fetch("/api/ai/models", { signal: controller.signal });
  if (!languageResponse.ok) throw new Error("检查模型列表读取失败");
  visualModels.value = (await languageResponse.json()).data;
}
let loaded = false;
// 面板开着时每 10 秒检查一次别处发起的任务；打开时立即检查一次。
let watchTimer: ReturnType<typeof setInterval> | undefined;
watch(visible, open => {
  clearInterval(watchTimer);
  if (!open) return;
  void run(async () => {
    if (!loaded) { await load(); loaded = true; }
    await refreshOverview();
    const id = workspaceStore.selectedProductionShotId || shotId.value;
    if (id && shots.value.some(shot => shot.id === id)) await selectShot(id);
    await refreshJobs();
  });
  watchTimer = setInterval(() => { if (loaded && !busy.value) void refreshJobs().catch(() => {}); }, 10000);
}, { immediate: true });
async function saveWorld() {
  await request(`/projects/${projectId}/world`, "PUT", world.value);
  await request(`/projects/${projectId}/looks/project`, "PUT", look.value);
  worldDirty.value = false; preview.value = null; message.value = "世界与影调已保存";
}
function clearAsset() { assetDetails = {}; editingAsset.value = ""; assetVersions.value = []; assetAudioBindings.value = []; assetAudioReference.value = ""; asset.value = { type: "Character", wornBy: "", identityDescription: "", defaultCostume: "", name: "", description: "", invariants: "", speech: "", behavior: "", authoritativeReference: "", referenceMediaIds: [] as string[], personaTags: emptyPersona() }; savedAsset = JSON.stringify(asset.value); }
async function editAsset(item: any) {
  if (JSON.stringify(asset.value) !== savedAsset) throw new Error("请先保存当前资产，再切换编辑对象");
  const value = await request(`/assets/${item.id}`); assetDetails = value; editingAsset.value = item.id; assetVersions.value = value.versions;
  assetAudioBindings.value = value.bindings.filter((binding: any) => binding.role === "AUDIO"); assetAudioReference.value = "";
  asset.value = { type: value.type, identityDescription: value.attributes?.identityDescription ?? "", defaultCostume: value.attributes?.styling?.costume ?? "", wornBy: value.attributes?.characterLook ? value.attributes.wornBy : "", name: value.name, description: value.description, invariants: value.invariants.join("\n"), speech: value.attributes?.characterDirection?.speech ?? "", behavior: value.attributes?.characterDirection?.behavior ?? "", authoritativeReference: value.attributes?.authoritativeReference ?? "", referenceMediaIds: references.value.filter(ref => value.references.includes(ref.id) && ref.mediaId).map(ref => ref.mediaId), personaTags: { ...emptyPersona(), ...(value.personaTags ?? {}) } };
  savedAsset = JSON.stringify(asset.value);
  if (assetEditor.value) { assetEditor.value.open = true; assetEditor.value.scrollIntoView({ block: "start", behavior: "smooth" }); }
}
function characterLooks(characterId: string) {
  return assets.value.filter(item => item.type === "Wardrobe" && item.attributes?.characterLook && item.attributes.wornBy === characterId);
}
function startCharacterLook() {
  if (JSON.stringify(asset.value) !== savedAsset) throw new Error("请先保存角色修改");
  const owner = editingAsset.value;
  clearAsset();
  asset.value.type = "Wardrobe";
  asset.value.wornBy = owner;
}
const personaPayload = (tags: Record<string, string>) => Object.fromEntries(Object.entries(tags).filter(([, v]) => v));
async function createAsset() {
  if (editingAsset.value) await ElMessageBox.confirm("将建立新的资产版本，已采用镜头需重新检查。历史版本保留。", "建立版本", { confirmButtonText: "建立", cancelButtonText: "取消" });
  const tags = personaPayload(asset.value.personaTags);
  const { wornBy, identityDescription, defaultCostume, speech, behavior, authoritativeReference, referenceMediaIds, ...form } = asset.value;
  const attributes = { ...(assetDetails.attributes ?? {}), ...(asset.value.type === "Character" ? { characterDirection: { ...assetDetails.attributes?.characterDirection, speech, behavior } } : {}) };
  if (form.type === "Character") {
    if (identityDescription || attributes.identityDescription) attributes.identityDescription = identityDescription.trim();
    if (defaultCostume || attributes.styling?.costume) attributes.styling = { ...attributes.styling, costume: defaultCostume.trim() };
  }
  if (form.type === "Wardrobe" && wornBy) Object.assign(attributes, { characterLook: true, wornBy });
  if (authoritativeReference) attributes.authoritativeReference = authoritativeReference;
  else attributes.authoritativeReference = null;
  const selectedReferences: string[] = [];
  for (const mediaId of new Set([...referenceMediaIds, authoritativeReference].filter(Boolean))) {
    let reference = references.value.find(ref => ref.mediaId === mediaId);
    if (!reference) {
      reference = await request(`/projects/${projectId}/references`, "POST", { kind: "image", name: asset.value.name, mediaId });
      references.value.push(reference);
    }
    selectedReferences.push(reference.id);
  }
  const item = await request(editingAsset.value ? `/assets/${editingAsset.value}/versions` : `/projects/${projectId}/assets`, "POST", {
    ...form, attributes, personaTags: tags, references: [...new Set([...(assetDetails.references ?? []).filter((id: string) => !references.value.some(ref => ref.id === id && ref.kind === "image")), ...selectedReferences])],
    invariants: asset.value.invariants.split(/\n/).map(value => value.trim()).filter(Boolean),
  });
  assets.value = editingAsset.value ? assets.value.map(value => value.id === item.id ? item : value) : [...assets.value, item]; clearAsset(); return item;
}
async function rollbackAsset(version: number) {
  await ElMessageBox.confirm("恢复将建立一个新版本，并影响后续镜头。现有版本保留。", "恢复资产", { confirmButtonText: "恢复", cancelButtonText: "取消" });
  const item = await request(`/assets/${editingAsset.value}/rollback`, "POST", { version }); assets.value = assets.value.map(value => value.id === item.id ? item : value); await editAsset(item);
}
async function approveAsset(id: string) {
  await ElMessageBox.confirm("批准后这些特征将作为生成约束。请确认资产说明已核对。", "批准资产", { confirmButtonText: "批准", cancelButtonText: "取消" });
  const item = await request(`/assets/${id}/approve`, "POST", {});
  assets.value = assets.value.map(asset => asset.id === id ? item : asset);
}
async function publishAsset(id: string) {
  const entry = await request(`/library/assets/${id}/publish`, "POST", {});
  await refreshAssetLibrary();
  message.value = `已收藏到资产库：${entry.name}`;
}
async function searchLibraryAssets() {
  assetTypeFilter.value = libraryFilter.value.type;
  const params = new URLSearchParams(Object.entries(libraryFilter.value).filter(([, v]) => v));
  const rows = await request(`/library/assets${params.size ? "?" + params : ""}`);
  libraryAssets.value = rows; librarySearched.value = true;
}
async function refreshLibrarySources() {
  const rows = await request("/library/assets?limit=500");
  librarySourceVersions.value = new Map(rows.filter((row: any) => row.sourceAssetId).map((row: any) => [row.sourceAssetId, row.sourceVersion]));
}
async function importLibraryAsset(entry: any) {
  const created = await request(`/projects/${projectId}/library/import/${entry.id}`, "POST", {});
  const existing = assets.value.some(asset => asset.id === created.id);
  assets.value = [...assets.value.filter(asset => asset.id !== created.id), created];
  await refreshAssetLibrary();
  message.value = existing ? `已在本项目：${created.name}，沿用现有资产` : `已导入：${created.name}（继承定妆参考）`;
}
async function saveShot() {
  comparePanel.value?.assertSaved();
  musicPanel.value?.assertSaved();
  if (!draft.value || !dirty.value) return;
  let confirm = false;
  if (detail.value.heroKeyframeId || detail.value.approvedTakeId) {
    await ElMessageBox.confirm("修改规格会使当前输出的检查记录过期，须重新检查后才能采用。原有版本保留。", "修改已采用镜头", { confirmButtonText: "保存修改", cancelButtonText: "取消" }); confirm = true;
  }
  const item = await request(`/shots/${shotId.value}`, "PATCH", { ...draft.value, sceneId: draft.value.sceneId ?? undefined, confirm, expectedUpdatedAt: baseUpdatedAt });
  dirty.value = false; baseUpdatedAt = item.updatedAt ?? undefined; detail.value.updatedAt = item.updatedAt; preview.value = null; message.value = "镜头规格已保存";
  await refreshResults();
  if (target.value) selectVersion(target.value);
}
function sceneLookId(characterId: string) {
  const shot = draft.value;
  const key = shot.source?.sceneId ? JSON.stringify([shot.source.revisionId, shot.source.sceneId]) : shot.sceneId;
  return sequences.value.find(item => item.id === shot.sequenceId)?.wardrobeByScene?.[key]?.[characterId] ?? "";
}
async function saveSceneLook(characterId: string, lookId: string) {
  await saveShot();
  const sequence = sequences.value.find(item => item.id === draft.value.sequenceId);
  sequence.wardrobeByScene = await request(`/shots/${shotId.value}/sceneWardrobe`, "PUT", { characterId, lookId: lookId || null });
  preview.value = null;
  await selectShot(shotId.value);
}
const { looks: resolvedLooks, lookPending, loading: looksLoading, error: looksError } = useShotLooks(() => detail.value, () => draft.value);
function lookImage(mediaId?: string | null) {
  const url = mediaId && assetPortraits.value[mediaId];
  return url ? mediaUrl(url) : undefined;
}
function wearState(characterId: string) {
  const lookId = resolvedLooks.value[characterId]?.lookId;
  const delta = draft.value.intendedStateDelta;
  return lookId ? delta?.wardrobe?.[lookId]?.note : delta?.characters?.[characterId]?.defaultWearNote;
}
function setWearState(characterId: string, note: string) {
  const look = resolvedLooks.value[characterId];
  if (!look) return;
  const delta = draft.value.intendedStateDelta ??= {};
  const group = delta[look.lookId ? "wardrobe" : "characters"] ??= {};
  const id = look.lookId ?? characterId;
  const field = look.lookId ? "note" : "defaultWearNote";
  const value = { ...group[id] };
  if (note.trim()) value[field] = note;
  else delete value[field];
  if (Object.keys(value).length) group[id] = value;
  else delete group[id];
  dirty.value = true;
}
function selectShotLook(characterId: string, lookId: string) {
  const selections = { ...draft.value.wardrobeByCharacter };
  if (lookId) selections[characterId] = lookId === "original" ? null : lookId;
  else delete selections[characterId];
  draft.value.wardrobeByCharacter = selections;
  dirty.value = true;
}
function changeShotAsset(id: string) {
  if (!draft.value.assetIds.includes(id) && draft.value.wardrobeByCharacter) delete draft.value.wardrobeByCharacter[id];
  if (draft.value.visibleAssetIds) draft.value.visibleAssetIds = [...new Set([...draft.value.visibleAssetIds, id])].filter(value => draft.value.assetIds.includes(value));
  if (draft.value.initiallyHiddenAssetIds) draft.value.initiallyHiddenAssetIds = draft.value.initiallyHiddenAssetIds.filter((value: string) => draft.value.assetIds.includes(value));
  dirty.value = true;
}
function setAssetVisibility(id: string, visible: boolean) {
  const ids = new Set<string>(draft.value.visibleAssetIds ?? draft.value.assetIds);
  if (visible) ids.add(id); else ids.delete(id);
  if (!visible && draft.value.initiallyHiddenAssetIds?.includes(id)) setLaterAppearance(id, false);
  draft.value.visibleAssetIds = [...ids]; dirty.value = true;
}
function setLaterAppearance(id: string, later: boolean) {
  const ids = new Set<string>(draft.value.initiallyHiddenAssetIds);
  if (later) ids.add(id); else ids.delete(id);
  draft.value.initiallyHiddenAssetIds = [...ids];
  dirty.value = true;
}
async function selectShot(id: string) {
  await saveShot();
  const result = id ? await request(`/shots/${id}`) : null;
  if (result && result.projectId !== projectId) throw new Error("镜头不属于当前项目");
  shotId.value = id; preview.value = null; targetId.value = ""; missingCanvasShot.value = undefined;
  workspaceStore.selectedProductionShotId = id;
  if (!id) { detail.value = null; draft.value = null; return; }
  detail.value = result;
  sequenceId.value = detail.value.sequenceId;
  baseUpdatedAt = detail.value.updatedAt ?? detail.value.createdAt;
  draft.value = structuredClone(toRaw(detail.value));
  draft.value.realism ??= Object.fromEntries(realismFields.map(field => [field[0], ""]));
  duration.value = draft.value.generationDuration ?? draft.value.duration;
  generateAudio.value = false;
  selectPendingVersion();
  void refreshJobs().catch(() => {});
  await refreshCandidatePool();
}
async function refreshCandidatePool() {
  candidateBatches.value = await request(`/projects/${projectId}/candidateBatches`);
  const shotBatch = candidateBatches.value.find(item => item.shotId === shotId.value);
  if (!shotBatch) { candidatePool.value = []; candidateScores.value = {}; return; }
  candidatePool.value = await request(`/candidateBatches/${shotBatch.id}/candidates`);
  candidateScores.value = Object.fromEntries(candidatePool.value.map(item => [item.id, item.scores?.overall ?? null]));
}
async function scoreOne(item: any) {
  const overall = candidateScores.value[item.id];
  if (overall == null) return;
  await request(`/candidates/${item.id}/score`, "POST", { scores: { overall } });
  message.value = "已记录评分";
}
async function promoteOne(item: any) {
  await ElMessageBox.confirm("采用后，该候选将成为绑定资产的定妆参考，后续镜头默认沿用。同批其余候选标记落选。", "采用定妆图", { confirmButtonText: "采用", cancelButtonText: "取消" });
  const result = await request(`/candidates/${item.id}/promote`, "POST", {});
  assets.value = await request(`/projects/${projectId}/assets`);
  preview.value = null;
  await refreshCandidatePool();
  message.value = result.heroKeyframeId ? "已采用并同步为主关键帧" : "已采用为资产定妆参考";
}
async function createShot() {
  await saveShot();
  let sequence = sequences.value.find(item => item.id === sequenceId.value);
  if (!sequence) { sequence = await request(`/projects/${projectId}/sequences`, "POST", { name: "主序列" }); sequences.value.push(sequence); }
  sequenceId.value = sequence.id;
  let scene = sequence.scenes?.[0];
  if (!scene) { scene = await request(`/projects/${projectId}/scenes`, "POST", { sequenceId: sequence.id, name: "场景 1" }); sequence.scenes = [scene]; }
  const item = await request(`/projects/${projectId}/shots`, "POST", { sequenceId: sequence.id, sceneId: scene.id, duration: duration.value || 5, title: `镜头 ${sequenceShots.value.length + 1}` });
  shots.value.push(item); await selectShot(item.id); section.value = "shot";
}
async function selectSequence(id: string) {
  await saveShot();
  sequenceId.value = id;
  await selectShot(sequenceShots.value[0]?.id ?? "");
}
async function createEpisode() {
  await saveShot();
  const episodeNumber = Math.max(0, ...sequences.value.map(item => item.episodeNumber ?? 0)) + 1;
  const sequence = await request(`/projects/${projectId}/sequences`, "POST", { name: `第 ${episodeNumber} 集`, kind: "serial", episodeNumber });
  sequences.value.push(sequence);
  await selectSequence(sequence.id);
}
async function uploadReference(event: Event, forAsset = false) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0]; if (!file) return;
  const response = await fetch(`/cloud/media?projectId=${encodeURIComponent(projectId!)}`, { method: "POST", headers: { "x-milimili-csrf": "1", "Content-Type": file.type }, body: file, signal: controller.signal });
  const media = await response.json();
  if (!response.ok) throw new Error(media.error?.message || "上传失败");
  const reference = await request(`/projects/${projectId}/references`, "POST", { kind: media.mime.split("/")[0], name: file.name, mediaId: media.id });
  references.value.push(reference);
  if (forAsset) { assetImages.value.unshift(media); asset.value.authoritativeReference = media.id; asset.value.referenceMediaIds.push(media.id); }
  else binding.value.referenceId = reference.id;
  input.value = "";
}
async function refreshMedia() {
  projectMedia.value = await request(`/projects/${projectId}/media`);
}
async function reuseMedia(media: any) {
  await saveShot();
  const version = await request(`/shots/${shotId.value}/importMedia`, "POST", { mediaId: media.id });
  await refreshResults();
  section.value = "review";
  const item = versions.value.find(item => item.id === version.id);
  if (item) selectVersion(item);
}
async function referenceMedia(media: any) {
  await saveShot();
  references.value = await request(`/projects/${projectId}/references`);
  const reference = references.value.find(item => item.mediaId === media.id) ?? await request(`/projects/${projectId}/references`, "POST", { kind: media.mime.split("/")[0], name: `素材 ${media.id.slice(-6)}`, mediaId: media.id, source: "mediaReuse" });
  if (!references.value.some(item => item.id === reference.id)) references.value.push(reference);
  binding.value.referenceId = reference.id;
  binding.value.role = media.mime.startsWith("audio/") ? "AUDIO" : media.mime.startsWith("video/") ? "PERFORMANCE" : "COMPOSITION";
  cropEnabled.value = false;
  section.value = "shot";
  message.value = "已选择参考，请设置用途与锁定强度后点击绑定。";
}
async function prepareBatch() {
  if (selectedModel.value?.cameraTrajectory) throw new Error("相机轨迹需逐镜校准，请使用单镜生成");
  await saveShot();
  if (worldDirty.value) await saveWorld();
  return { kind: kind.value as "image" | "video", request: generationRequest() };
}
async function assembleMusic() {
  await saveShot();
  if (!sequenceId.value) throw new Error("请选择序列");
  await request(`/sequences/${sequenceId.value}/timeline/conform`, "POST", { reset: false });
  section.value = "edit";
  await editPanel.value?.openSequence(sequenceId.value);
  message.value = "已同步原曲与镜头到剪辑；手工剪辑保留，最终导出仍需完成镜头与音画检查";
}
async function uploadAssetAudio(event: Event) {
  const previous = binding.value.referenceId;
  await uploadReference(event);
  assetAudioReference.value = binding.value.referenceId;
  binding.value.referenceId = previous;
}
async function bindAssetAudio() {
  if (assetAudioBindings.value.some(item => item.referenceId === assetAudioReference.value)) throw new Error("该音频已绑定");
  const result = await request(`/assets/${editingAsset.value}/bindings`, "POST", { referenceId: assetAudioReference.value, role: "AUDIO", lockLevel: "CONTROL", weight: 1 });
  assetAudioBindings.value.push(result); assetAudioReference.value = ""; preview.value = null;
}
async function removeAssetAudio(item: any) {
  await request(`/bindings/${item.id}?confirm=1`, "DELETE");
  assetAudioBindings.value = assetAudioBindings.value.filter(binding => binding.id !== item.id); preview.value = null;
}
async function bindReference() {
  await saveShot();
  if (detail.value.heroKeyframeId || detail.value.approvedTakeId) await ElMessageBox.confirm("添加参考会改变镜头约束，旧素材保留，采用前需重新检查。", "添加镜头参考", { confirmButtonText: "绑定参考", cancelButtonText: "取消" });
  await request(`/shots/${shotId.value}/bindings`, "POST", { ...binding.value, ...(cropEnabled.value ? { crop: referenceCrop.value } : {}) });
  await refreshResults();
  if (target.value) selectVersion(target.value);
  preview.value = null;
}
async function removeBinding(item: any) {
  await ElMessageBox.confirm("解除此参考将改变镜头约束，已有输出需重新检查。", "解除参考", { confirmButtonText: "解除", cancelButtonText: "取消" });
  await saveShot();
  await request(`/bindings/${item.id}?confirm=1`, "DELETE"); await refreshResults();
  if (target.value) selectVersion(target.value);
  preview.value = null;
}
async function startRepair(id: string, entry?: { note: string; point?: { x: number; y: number } }) {
  await saveShot();
  const frame = versions.value.find(item => item.id === id && item.type === "keyframe" && item.media?.mime.startsWith("image/"));
  if (!frame) throw new Error("请先选择当前镜头的图像关键帧");
  kind.value = "image";
  await nextTick();
  repairAssetId.value = ""; asBatch.value = false;
  localRepair.value = { keyframeId: id, kind: ["face_artifact", "hand_artifact", "anatomy_failure", "plastic_surface"].includes(observation.value) ? observation.value : "", target: { region: entry?.point ? `画面横向 ${Math.round(entry.point.x * 100)}%、纵向 ${Math.round(entry.point.y * 100)}% 附近` : "" }, note: entry?.note ?? reviewNote.value };
  section.value = "generate";
}
function generationRequest() {
  const model = selectedModel.value; if (!model) throw new Error("请选择模型");
  const repair = section.value === "generate" ? localRepair.value : null;
  if (repair && (!repair.kind || !repair.target.region.trim())) throw new Error("请选择局部修改类型，并填写实际对象与部位");
  if (model.cameraTrajectory && (!cameraTrajectory.value || !imageAndCameraOnly.value)) throw new Error("请导入轨迹并确认图像与相机控制范围");
  return { providerId: model.providerId, modelId: model.modelId, ratio: repair ? undefined : ratio.value, ...(repair ? { localRepair: { ...repair, target: { ...repair.target, ...(repairAssetId.value ? { assetId: repairAssetId.value } : {}) } } } : {}), ...(kind.value === "image" ? (size.value ? { size: size.value } : {}) : { mode: modeKey.value ? JSON.parse(modeKey.value) : undefined, resolution: resolution.value, duration: duration.value, ...(model.audio === "optional" ? { generateAudio: generateAudio.value } : {}), ...(model.cameraTrajectory ? { cameraTrajectory: cameraTrajectorySchema.parse(cameraTrajectory.value), imageAndCameraOnly: imageAndCameraOnly.value } : {}) }) };
}
async function loadTrajectory(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  const currentShot = shotId.value, currentModel = modelKey.value;
  cameraTrajectory.value = undefined; imageAndCameraOnly.value = false;
  if (!file) return;
  if (file.size > 512 * 1024) throw new Error("轨迹文件超过 512 KB");
  const document = JSON.parse(await file.text());
  const trajectory = cameraTrajectorySchema.parse(document.cameraTrajectory ?? document);
  if (shotId.value !== currentShot || modelKey.value !== currentModel) throw new Error("镜头或模型已切换，请重新导入轨迹");
  cameraTrajectory.value = trajectory;
  input.value = "";
}
async function production(requestId?: string, candidateBatchId?: string) {
  const response = await fetch("/api/ai/media/production", { method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json", "x-toonflow-workspace": "1" }, body: JSON.stringify({ directory: props.directory, shotId: shotId.value, kind: kind.value, request: generationRequest(), requestId, fingerprint: preview.value?.fingerprint, ...(candidateBatchId ? { candidateBatchId } : {}) }) });
  const result = await response.json(); if (!response.ok) throw new Error(result.message || "镜头生成失败"); return result.data;
}
async function compile() { if (kind.value === "video" && (draft.value.generationDuration ?? draft.value.duration) !== duration.value) { draft.value.generationDuration = duration.value; dirty.value = true; } await saveShot(); if (worldDirty.value) await saveWorld(); preview.value = await production(); compiledMedia.value = await Promise.all(preview.value.compiled.inputs.filter((item: any) => item.sent && item.mediaId).map(async (item: any) => ({ ...await request(`/media/${item.mediaId}`), role: item.role }))); pendingRequestId = ""; }
async function generate() {
  pendingRequestId ||= crypto.randomUUID();
  let candidateBatchId = asBatch.value ? batchId.value || undefined : undefined;
  if (asBatch.value && !candidateBatchId) {
    const batch = await request(`/projects/${projectId}/candidateBatches`, "POST", { kind: kind.value, promptFingerprint: preview.value?.fingerprint ?? crypto.randomUUID(), shotId: shotId.value, ...(batchAssetId.value ? { assetId: batchAssetId.value } : {}) });
    candidateBatchId = batch.id;
    candidateBatches.value.unshift(batch);
    batchId.value = batch.id;
  }
  await production(pendingRequestId, candidateBatchId); pendingRequestId = ""; preview.value = null; message.value = "生成任务已提交";
  asBatch.value = false; batchAssetId.value = "";
  await refreshJobs();
}
// 助手或画布在别处发起的任务也要跟上：任务出现或状态变化时刷新当前镜头，几秒内跑完的任务也不会漏。
let jobSignature = "";
async function refreshJobs() {
  const result = await request(`/generations?projectId=${encodeURIComponent(projectId!)}`);
  jobs.value = (Array.isArray(result) ? result : result.items ?? []).filter((job: any) => job.targetType === "shot");
  const signature = jobs.value.map(job => `${job.id}:${job.status}`).join(",");
  const changed = jobSignature !== "" && signature !== jobSignature;
  jobSignature = signature;
  clearTimeout(pollTimer);
  if (jobs.value.some(job => ["QUEUED", "RUNNING"].includes(job.status))) pollTimer = setTimeout(() => void refreshJobs().catch(cause => { if (!controller.signal.aborted) error.value = cause.message; }), 1800);
  if (changed) await refreshResults();
}
async function refreshResults() {
  if (shotId.value) {
    detail.value = await request(`/shots/${shotId.value}`);
    if (!dirty.value) {
      baseUpdatedAt = detail.value.updatedAt ?? detail.value.createdAt;
      draft.value = structuredClone(toRaw(detail.value));
    }
    if (!targetId.value) selectPendingVersion();
    await refreshCandidatePool();
  }
  await refreshOverview();
  window.dispatchEvent(new Event("milimiliProductionUpdated"));
}
// 按提交时间选待处理 Take，避免旧任务晚完成抢占新方案；不改变用户当前选择或采用状态。
function selectPendingVersion() {
  const current = target.value;
  if (current && ["variant", "candidate"].includes(current.status)) return;
  const newest = (type: string, status: string) => versions.value.filter(item => item.type === type && item.status === status)
    .sort((left, right) => String(left.requestedAt ?? left.createdAt).localeCompare(String(right.requestedAt ?? right.createdAt))).at(-1);
  const pending = !detail.value?.heroKeyframeId ? newest("keyframe", "variant") : !detail.value?.approvedTakeId ? newest("take", "candidate") : undefined;
  if (pending) selectVersion(pending);
  else targetId.value = "";
}
// 按镜头顺序找下一个还没批准 Take 的镜头，连续检查时不用回到镜头条。
const nextPendingShot = computed(() => {
  const ordered = sequenceShots.value;
  const index = ordered.findIndex(shot => shot.id === shotId.value);
  return [...ordered.slice(index + 1), ...ordered.slice(0, Math.max(index, 0))].find(shot => !shot.approvedTakeId && shot.id !== shotId.value);
});
async function cancelJob(id: string) { await request(`/generations/${id}/cancel`, "POST", {}); await refreshJobs(); }
// 结束状态按镜头规格推算的计划结果预填，用户只改与画面不符的地方。
const stateKinds: Record<string, string> = { Character: "characters", Wardrobe: "wardrobe", Environment: "environment" };
const kindOf = (type: string) => stateKinds[type] ?? "props";
function plannedNote(value: unknown) {
  if (!value || typeof value !== "object") return "与开始时一致";
  const state = value as Record<string, unknown>;
  if (typeof state.note === "string" && state.note.trim()) return state.note;
  const parts: string[] = [];
  if (state.present === true) parts.push("在场");
  if (state.present === false) parts.push("不在画面中");
  if (typeof state.heldBy === "string" && state.heldBy !== "unknown") parts.push(`由 ${assets.value.find(item => item.id === state.heldBy)?.name ?? state.heldBy} 拿着`);
  for (const [key, item] of Object.entries(state)) {
    if (["name", "present", "heldBy", "note"].includes(key) || item === null || item === "") continue;
    parts.push(`${key === "defaultWearNote" ? "默认定装穿着状态" : key}：${typeof item === "object" ? JSON.stringify(item) : item}`);
  }
  return parts.join("，") || "与开始时一致";
}
// 预填时记下计划状态：用户没改的资产连同结构化字段（如 heldBy）一起提交，连续性检查才能继续按字段比对。
let plannedStates: Record<string, { state: Record<string, unknown> | undefined; note: string }> = {};
function selectVersion(item: any) {
  try { comparePanel.value?.assertSaved(); }
  catch (cause) { error.value = (cause as Error).message; return; }
  targetId.value = item.id; reviewNote.value = ""; observation.value = "";
  reviewedFields.value = []; dismissedKinds.value = []; fullPlayback.value = false;
  speechChecked.value = false; lipSyncChecked.value = false; speechNote.value = "";
  techniqueReviews.value = Object.fromEntries(qualityReviewPlan(detail.value ?? {}, item.type).techniques.map(technique => [technique.id, { verdict: "unverified", note: "" }]));
  motionReviews.value = Object.fromEntries((qualityReviewPlan(detail.value ?? {}, item.type).motionPlan?.checkpoints ?? []).map(checkpoint => [checkpoint.id, { verdict: "unverified", note: "" }]));
  const previous = (detail.value?.qc ?? []).filter((report: any) => report.targetId === item.id).at(-1);
  if (previous?.current) {
    const evidence = previous.evidence;
    for (const check of evidence.techniqueReview ?? []) if (techniqueReviews.value[check.id]) techniqueReviews.value[check.id] = { verdict: check.verdict, note: check.note };
    for (const check of evidence.motionReview ?? []) if (motionReviews.value[check.id]) motionReviews.value[check.id] = { verdict: check.verdict, note: check.note };
    reviewedFields.value = [...(evidence.reviewed ?? [])]; fullPlayback.value = evidence.fullPlayback === true;
    speechChecked.value = evidence.audioReview?.speech === "pass"; lipSyncChecked.value = evidence.audioReview?.lipSync === "pass";
    speechNote.value = evidence.audioReview?.note ?? ""; reviewNote.value = evidence.note ?? "";
  }
  const planned = previous?.current && previous.evidence.observedStateDelta ? previous.evidence.observedStateDelta : detail.value?.state?.result ?? {};
  plannedStates = Object.fromEntries(shotAssets.value.map(asset => {
    const state = planned[kindOf(asset.type)]?.[asset.id];
    return [asset.id, { state, note: plannedNote(state) }];
  }));
  stateNotes.value = Object.fromEntries(Object.entries(plannedStates).map(([id, item]) => [id, item.note]));
}
function useDirectorNote(entry: { targetId: string; note: string; point?: { x: number; y: number }; time?: number }) {
  void run(async () => {
    comparePanel.value?.assertSaved();
    const version = versions.value.find(item => item.id === entry.targetId);
    if (!version) throw new Error("批注对应的版本已不存在，请刷新镜头");
    if (targetId.value !== version.id) selectVersion(version);
    const location = [entry.time === undefined ? "" : `${entry.time.toFixed(2)} 秒`, entry.point ? `位置 ${Math.round(entry.point.x * 100)}%, ${Math.round(entry.point.y * 100)}%` : ""].filter(Boolean).join(" · ");
    const text = [reviewNote.value, `导演批注${location ? `（${location}）` : ""}：${entry.note}`].filter(Boolean).join("\n");
    if (text.length > 4000) throw new Error("问题说明超过 4000 字，请先整理现有说明");
    reviewNote.value = text;
    message.value = "批注已带入对应版本，请选择问题类型并记录；尚未提交检查或触发重生成";
    await nextTick(); reviewNoteInput.value?.focus(); reviewNoteInput.value?.scrollIntoView({ block: "center" });
  });
}
function versionLabel(item: any) {
  if (item.id === detail.value?.heroKeyframeId) return "当前主帧";
  if (item.id === detail.value?.approvedTakeId) return "当前采用";
  return ({ variant: "候选", candidate: "候选", superseded: "历史版本", rejected: "已拒绝", hero: "历史主帧", approved: "历史采用" } as Record<string, string>)[item.status] ?? item.status;
}
async function basicReview() {
  const item = target.value;
  await request(`/shots/${shotId.value}/qc`, "POST", { targetType: item.type, targetId: item.id, basic: true });
  await refreshResults();
}
async function autoReview() { const item = target.value; await request(`/shots/${shotId.value}/qc`, "POST", { targetType: item.type, targetId: item.id, auto: true, visionModel: { providerId: JSON.parse(visionModelKey.value)[0], modelId: JSON.parse(visionModelKey.value)[1] } }); await refreshResults(); }
// 仅提交用户实际确认的维度；不把点击批准转换为所有维度自动通过。
function reviewPayload(item: any, onlyProblems = false) {
  const observedStateDelta: Record<string, Record<string, unknown>> = {};
  if (item.type === "take") for (const asset of shotAssets.value) {
    const note = stateNotes.value[asset.id]?.trim() || "与开始时一致";
    const planned = plannedStates[asset.id];
    // 改过的说明以用户为准，规格里的结构化字段可能已不成立，只记文字。
    (observedStateDelta[kindOf(asset.type)] ??= {})[asset.id] = planned && note === planned.note && planned.state ? { ...planned.state, note } : { note };
  }
  return { targetType: item.type, targetId: item.id, reviewed: onlyProblems ? [] : reviewedFields.value, note: reviewNote.value, fullPlayback: fullPlayback.value, reviewedSegments: speechChecked.value ? qualityPlan.value.speechRanges : [], dismissedKinds: dismissedKinds.value,
    ...(item.type === "take" && qualityPlan.value.techniques.length ? { techniqueReview: qualityPlan.value.techniques.map(technique => ({ id: technique.id, ...techniqueReviews.value[technique.id] })).filter(check => !onlyProblems || check.verdict === "revise") } : {}),
    ...(item.type === "take" && qualityPlan.value.motionPlan?.checkpoints.length ? { motionReview: qualityPlan.value.motionPlan.checkpoints.map(checkpoint => ({ id: checkpoint.id, ...motionReviews.value[checkpoint.id] })).filter(check => !onlyProblems || check.verdict === "revise") } : {}),
    ...(item.type === "take" && !onlyProblems && speechReviewRequired.value ? { audioReview: { speech: speechChecked.value ? "pass" : "fail", lipSync: needsLipSync(detail.value ?? {}) ? lipSyncChecked.value ? "pass" : "fail" : "notApplicable", note: speechNote.value, ...(item.speechSync ? { inspectionKey: item.speechSync.inspectionKey, referenceMediaId: item.speechSync.referenceMediaId } : {}) } } : {}),
    ...(item.type === "take" && !onlyProblems ? { observedStateDelta } : {}), observations: observation.value ? [{ kind: observation.value, note: reviewNote.value }] : [] };
}
async function saveReview() {
  await request(`/shots/${shotId.value}/qc`, "POST", reviewPayload(target.value, true));
  await refreshResults(); message.value = "问题已记录，已保留原素材；其他镜头可继续，未触发重生成";
}
async function confirmVersion() {
  comparePanel.value?.assertSaved();
  const item = target.value;
  const sequenceId = detail.value.sequenceId;
  const context = getCanvas?.();
  const canvasId = context?.id;
  await request(`/shots/${shotId.value}/qc`, "POST", reviewPayload(item));
  const result = await request(`/${item.type === "keyframe" ? "keyframes" : "takes"}/${item.id}/${item.type === "keyframe" ? "promote" : "approve"}`, "POST", {});
  await refreshResults(); selectPendingVersion();
  message.value = result.autoRenderError || (result.autoRender ? "全部镜头已采用，正在合成粗剪；完成后可查看接缝并调整，再导出定稿" : item.type === "keyframe" ? "主关键帧已选定" : "Take 已批准，结束状态已记录");
  if (result.autoRender) {
    section.value = "edit";
    await editPanel.value?.trackRender(result.autoRender.id, sequenceId, context && canvasId ? { context, id: canvasId } : undefined);
  }
}
async function flushSave() { if (batchBusy.value) throw new Error("正在处理批量记录，请完成后再关闭"); if (castingBusy.value) throw new Error("角色正在加入项目，请稍后再关闭"); if (JSON.stringify(asset.value) !== savedAsset) throw new Error("资产修改尚未保存，请先建立或保存资产版本"); if (worldDirty.value) await saveWorld(); await saveShot(); }
async function closePanel(done: () => void) { try { await flushSave(); done(); } catch (cause) { error.value = cause instanceof Error ? cause.message : "未保存，面板保持打开"; } }
async function refreshOverview() {
  const [items, sequenceItems] = await Promise.all([request(`/projects/${projectId}/shots`), request(`/projects/${projectId}/sequences`)]);
  shots.value = items; sequences.value = sequenceItems;
  if (!sequences.value.some(item => item.id === sequenceId.value)) sequenceId.value = sequences.value[0]?.id ?? "";
}
async function locateShot(id: string, title: string, create = false) {
  await flushSave();
  if (!shots.value.some(shot => shot.id === id)) throw new Error("镜头不属于当前项目，请刷新总览");
  if (!focusShot) throw new Error("画布尚未就绪");
  if (!(await focusShot(id, title, create))) { missingCanvasShot.value = { id, title }; return; }
  missingCanvasShot.value = undefined;
  visible.value = false;
}
async function openShot(id: string, tab = "review") {
  await run(async () => { if (!loaded) { await load(); loaded = true; } await refreshOverview(); await selectShot(id); section.value = tab; visible.value = true; });
}
async function refreshAssetLibrary() {
  const [images, refs, projectAssets] = await Promise.all([request(`/projects/${projectId}/assetImages`), request(`/projects/${projectId}/references`), request(`/projects/${projectId}/assets`)]);
  assetImages.value = images; references.value = refs; assets.value = projectAssets;
  await Promise.all([searchLibraryAssets(), refreshLibrarySources()]);
  castingPicker.value?.refresh();
}
async function toggleFavorite(entry: any) {
  await request(`/library/assets/${entry.id}/favorite`, "PUT", { favorite: !entry.favorite });
  await searchLibraryAssets();
  castingPicker.value?.refresh();
}
async function removeAsset(item: any) {
  const approved = item.approvalStatus === "approved";
  await ElMessageBox.confirm(`确定删除「${item.name}」？${approved ? "该资产已批准，引用它的镜头将失去此资产。" : ""}已收藏到资产库的副本不受影响。`, "删除资产", { confirmButtonText: "删除", cancelButtonText: "取消", type: "warning" });
  await request(`/assets/${item.id}${approved ? "?confirm=1" : ""}`, "DELETE");
  if (editingAsset.value === item.id) clearAsset();
  await refreshAssetLibrary();
  message.value = `已删除资产：${item.name}`;
}
async function removeLibraryAsset(entry: any) {
  await ElMessageBox.confirm(`确定从资产库删除「${entry.name}」？已导入各项目的资产不受影响。`, "从库中删除", { confirmButtonText: "删除", cancelButtonText: "取消", type: "warning" });
  await request(`/library/assets/${entry.id}`, "DELETE");
  await refreshAssetLibrary();
  message.value = `已从资产库删除：${entry.name}`;
}
async function generateCharacter() {
  const owner = asset.value.type === "Wardrobe" ? asset.value.wornBy : undefined;
  const item = editingAsset.value && JSON.stringify(asset.value) === savedAsset ? { id: editingAsset.value } : await createAsset();
  emit("generateCharacter", item.id, owner);
  visible.value = false;
}
async function openLibrary(type?: "Character") {
  if (type) { assetTypeFilter.value = type; libraryFilter.value.type = type; }
  section.value = "assets"; visible.value = true;
  if (loaded) await run(refreshAssetLibrary);
}
defineExpose({ flushSave, openShot, openLibrary });
</script>

<style scoped lang="scss">
.productionPanel {
  .mediaGrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; margin: 16px 0;
    article { display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px solid var(--studioBorder); border-radius: var(--ui-radius); }
    img, video, audio { width: 100%; max-height: 180px; object-fit: contain; }
  }
  .versionList button { display: grid; gap: 6px; width: 180px; text-align: left; img { width: 100%; height: 96px; object-fit: contain; } small { overflow-wrap: anywhere; } }
  .bindingList { list-style: none; padding: 0; li { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; padding: 12px 0; border-bottom: 1px solid var(--studioBorder); } }
  color: var(--studioInk); font-size: 14px;
  .productionTabs, .shotNavigation, .versionList { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 20px; align-items: end; }
  .productionTabs { position: sticky; top: 0; z-index: 1; background: var(--studioSurface); padding: 8px 0; }
  .assetTypeTabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
  fieldset { border: 0; padding: 0; min-width: 0; }
  h3 { font-size: 16px; margin: 24px 0 16px; }
  label { display: flex; flex-direction: column; gap: 8px; line-height: 1.5; }
  input, select, textarea { box-sizing: border-box; width: 100%; min-height: 44px; padding: 10px; color: var(--studioInk); background: var(--studioSurface); border: 1px solid var(--studioBorder); border-radius: var(--ui-radius); font: inherit; }
  textarea { resize: vertical; }
  button { min-height: 44px; padding: 8px 16px; border: 1px solid var(--studioBorder); border-radius: var(--ui-radius); background: var(--studioSurface); color: var(--studioInk); cursor: pointer; }
  button[aria-pressed="true"] { background: var(--studioInk); color: var(--studioSurface); }
  button:disabled { opacity: .5; cursor: not-allowed; }
  :is(button, input, select, textarea):focus-visible { outline: 2px solid var(--studioDone); outline-offset: 2px; }
  .fieldGrid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; margin-bottom: 20px; }
  .checkList { display: flex; flex-wrap: wrap; gap: 16px; margin-bottom: 16px; label { flex-direction: row; align-items: center; } input { width: 20px; min-height: 20px; } }
  .jobList { padding: 0; list-style: none; li { padding: 12px 0; border-bottom: 1px solid var(--studioBorder); display: flex; justify-content: space-between; gap: 16px; } small { display: block; } }
  .characterLooks { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; h3 { width: 100%; } }
  .assetPortrait { display: block; width: 180px; max-height: 240px; object-fit: contain; margin: 12px 0; border-radius: var(--ui-radius); }
  .assetImagePicker { margin: 12px 0; summary { cursor: pointer; } .assetImageGrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 8px; margin-top: 8px; max-height: 360px; overflow: auto; button, label { padding: 6px; display: flex; flex-direction: column; gap: 4px; &[aria-pressed="true"] { outline: 2px solid var(--el-color-primary); } img { width: 100%; height: 120px; object-fit: contain; } span { font-size: 11px; } } } }
  .libraryFilters, .libraryManagement, .assetEditor { margin: 16px 0; summary { cursor: pointer; padding: 12px 0; } }
  .assetAdvanced { margin: 16px 0; summary { cursor: pointer; padding: 12px 0; } }
  .libraryList, .projectAssetGrid {
    padding: 0; list-style: none; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(200px, 100%), 1fr)); gap: 16px;
    li { min-width: 0; padding: 12px; border: 1px solid var(--studioBorder); border-radius: var(--ui-radius); display: flex; flex-direction: column; gap: 12px;
      figure { margin: 0; .libraryPortrait { display: block; width: 100%; aspect-ratio: 3 / 4; border-radius: var(--ui-radius); background: var(--studioRail); } }
      .libraryMeta { display: flex; flex-direction: column; gap: 8px; overflow-wrap: anywhere; details { summary { cursor: pointer; } p { margin: 8px 0; } } }
      .assetCard { display: flex; flex-direction: column; text-align: left; gap: 8px; padding: 0; border: 0; overflow-wrap: anywhere; img { width: 100%; aspect-ratio: 3 / 4; object-fit: contain; border-radius: var(--ui-radius); background: var(--studioRail); } }
    }
  }
  .candidateGrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 16px; margin-top: 12px; figure { margin: 0; border: 1px solid var(--studioBorder); border-radius: var(--ui-radius); padding: 8px; img, video { width: 100%; max-height: 220px; object-fit: contain; background: var(--studioRail); } &.promoted { border-color: var(--studioDone); border-width: 2px; } figcaption { font-size: 12px; margin: 8px 0; } .candidateActions { display: flex; gap: 8px; align-items: center; input { width: 64px; flex: none; min-height: 36px; } button { min-height: 36px; padding: 4px 10px; font-size: 12px; flex: none; } } } }
  .sentReferences { display: flex; flex-wrap: wrap; gap: 12px; figure { width: 180px; margin: 0; img, video, audio { width: 100%; max-height: 180px; object-fit: contain; } figcaption { overflow-wrap: anywhere; font-size: 12px; } } }
  .outputPreview { display: block; width: 100%; max-height: 420px; object-fit: contain; background: var(--studioRail); margin: 16px 0; }
  .generationPreview, .reviewReport { padding: 16px 0; border-top: 1px solid var(--studioBorder); margin-top: 16px; }
  .errorMessage, .attention { color: var(--studioAttention); }
  .statusMessage { color: var(--studioDone); }
  .fullField { margin: 16px 0; }
  .reviewHint { margin: 0 0 16px; font-size: 13px; line-height: 1.6; color: var(--studioMuted); }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; line-height: 1.6; }
  small { color: var(--studioMuted); }
  @media (max-width: 640px) { .fieldGrid { grid-template-columns: 1fr; } .productionTabs { position: static; } }
}
</style>
