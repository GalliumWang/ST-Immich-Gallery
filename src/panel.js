import {
    DEFAULT_EXCLUDE_REGEXES,
    DEFAULT_SERVER_URL,
    DEFAULT_SYSTEM_PROMPT,
    createEmptyBranch,
    deepClone,
    extractProfileSnapshot,
    mergeWithDefaults,
} from './defaults.js';
import { resolveMediaUrl } from './api.js';

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getTriState(branch, anyKey, allKey, noneKey, id) {
    if ((branch[anyKey] || []).includes(id)) return 'any';
    if ((branch[allKey] || []).includes(id)) return 'all';
    if ((branch[noneKey] || []).includes(id)) return 'none';
    return 'off';
}

function setTriState(branch, anyKey, allKey, noneKey, id, nextState) {
    branch[anyKey] = (branch[anyKey] || []).filter((x) => x !== id);
    branch[allKey] = (branch[allKey] || []).filter((x) => x !== id);
    branch[noneKey] = (branch[noneKey] || []).filter((x) => x !== id);
    if (nextState === 'any') branch[anyKey].push(id);
    else if (nextState === 'all') branch[allKey].push(id);
    else if (nextState === 'none') branch[noneKey].push(id);
}

function cycleTriState(cur) {
    if (cur === 'off') return 'any';
    if (cur === 'any') return 'all';
    if (cur === 'all') return 'none';
    return 'off';
}

export function createGalleryPanel({
    api,
    getSettings,
    onUpdateSettings,
    onApplyProfile,
    onTriggerLatestMessage,
    onOpenLightbox,
    onOpenChange,
}) {
    let modalEl = null;
    let openState = false;
    let activeTab = 'filter';
    let activeBranchIdx = 0;

    let metaCache = null;
    let presets2284 = [];
    let rpProfiles = [];
    let previewItems = [];
    let previewTotal = null;
    let previewNextCursor = null;
    let previewLoading = false;
    let tagSearchText = '';
    let albumSearchText = '';
    let peopleSearchText = '';
    let statusBanner = { type: 'info', text: '' };
    let testInputText = '';
    let testResult = null;
    let testExtractedExpanded = false;
    let llmModels = [];

    function notify(type, text) {
        statusBanner = { type, text };
        const el = modalEl?.querySelector('#ig-panel-status');
        if (el) {
            el.className = `ig-status ig-status-${type}`;
            el.textContent = text;
            el.style.display = text ? 'block' : 'none';
        }
    }

    async function loadServerData({ force = false } = {}) {
        if (!force && metaCache) return;
        try {
            notify('info', '正在连接 2284 图库服务拉取标签/相册/人物...');
            const [meta, p2284, profs] = await Promise.all([
                api.getMeta(),
                api.list2284Presets().catch(() => ({ presets: [] })),
                api.listProfiles().catch(() => ({ profiles: [] })),
            ]);
            metaCache = meta;
            presets2284 = p2284?.presets || [];
            rpProfiles = profs?.profiles || [];
            notify('ok', `已连接 2284（${meta.tags?.length || 0} 标签 · ${meta.albums?.length || 0} 相册 · ${meta.libraries?.length || 0} 图库）`);
            renderBody();
        } catch (err) {
            notify('error', `无法连接 2284 服务 (${api.baseUrl()}): ${err.message}`);
        }
    }

    async function runPreview({ append = false } = {}) {
        const s = getSettings();
        previewLoading = true;
        renderPreviewGrid();
        try {
            const q = deepClone(s.query);
            q.pageSize = 36;
            q.cursor = append ? previewNextCursor : null;
            const resp = await api.searchPreview(q);
            const items = resp?.items || [];
            previewItems = append ? [...previewItems, ...items] : items;
            if (resp?.total !== null && resp?.total !== undefined) {
                previewTotal = resp.total;
            }
            previewNextCursor = resp?.nextCursor || null;
            if (resp?.note) {
                notify('info', resp.note);
            } else {
                notify('ok', `预览完成：当前返回 ${previewItems.length} 项${previewTotal !== null ? `（总命中 ${previewTotal} 项）` : ''}`);
            }
        } catch (err) {
            notify('error', `预览检索失败: ${err.message}`);
        } finally {
            previewLoading = false;
            renderPreviewGrid();
        }
    }

    function ensureModal() {
        if (modalEl && document.body.contains(modalEl)) return modalEl;
        const wrap = document.createElement('div');
        wrap.id = 'ig-modal-backdrop';
        wrap.className = 'ig-modal-backdrop';
        wrap.innerHTML = `
            <div class="ig-modal" role="dialog" aria-label="Immich RP 图库插件">
                <div class="ig-modal-head">
                    <div class="ig-head-left">
                        <span class="ig-head-title"><i class="fa-solid fa-images"></i> Immich RP 图库</span>
                        <label class="ig-switch" title="开启后每轮 AI 回复自动按当前筛选与策略配图">
                            <input type="checkbox" id="ig-master-enable" />
                            <span class="ig-switch-slider"></span>
                            <span class="ig-switch-label" id="ig-master-label">已关闭</span>
                        </label>
                    </div>
                    <div class="ig-head-right">
                        <button type="button" class="ig-btn ig-btn-sm" id="ig-btn-pick-latest" title="立即按当前设置给聊天中最新一条 AI 回复配图"><i class="fa-solid fa-wand-magic-sparkles"></i> 立即配图</button>
                        <button type="button" class="ig-btn ig-btn-sm" id="ig-btn-refresh-meta" title="重新从 2284 同步标签/相册/预设"><i class="fa-solid fa-rotate"></i></button>
                        <button type="button" class="ig-btn ig-btn-sm" id="ig-btn-close" title="关闭面板"><i class="fa-solid fa-xmark"></i></button>
                    </div>
                </div>
                <div id="ig-panel-status" class="ig-status" style="display:none"></div>
                <div class="ig-tabs">
                    <button type="button" class="ig-tab active" data-tab="filter"><i class="fa-solid fa-filter"></i> 筛选与预览</button>
                    <button type="button" class="ig-tab" data-tab="strategy"><i class="fa-solid fa-dice"></i> 选图策略 & 动态提词</button>
                    <button type="button" class="ig-tab" data-tab="display"><i class="fa-solid fa-sliders"></i> 展示、预设与连接</button>
                </div>
                <div class="ig-modal-body" id="ig-modal-body"></div>
            </div>
        `;

        wrap.addEventListener('click', (e) => {
            if (e.target === wrap) close();
        });
        wrap.querySelector('#ig-btn-close')?.addEventListener('click', () => close());
        wrap.querySelector('#ig-btn-refresh-meta')?.addEventListener('click', () => loadServerData({ force: true }));
        wrap.querySelector('#ig-btn-pick-latest')?.addEventListener('click', async () => {
            notify('info', '正在为当前最新 AI 回复抽图...');
            try {
                await onTriggerLatestMessage();
                notify('ok', '已完成本轮配图');
            } catch (err) {
                notify('error', `配图失败: ${err.message}`);
            }
        });
        wrap.querySelector('#ig-master-enable')?.addEventListener('change', (e) => {
            const enabled = Boolean(e.target.checked);
            onUpdateSettings({ enabled });
            syncHeaderMaster();
        });
        wrap.querySelectorAll('.ig-tab').forEach((btn) => {
            btn.addEventListener('click', () => {
                activeTab = btn.dataset.tab;
                wrap.querySelectorAll('.ig-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === activeTab));
                renderBody();
            });
        });

        document.body.appendChild(wrap);
        modalEl = wrap;
        return wrap;
    }

    function syncHeaderMaster() {
        if (!modalEl) return;
        const s = getSettings();
        const chk = modalEl.querySelector('#ig-master-enable');
        const lbl = modalEl.querySelector('#ig-master-label');
        if (chk) chk.checked = Boolean(s.enabled);
        if (lbl) {
            lbl.textContent = s.enabled ? '已开启' : '已关闭';
            lbl.classList.toggle('ig-on', Boolean(s.enabled));
        }
    }

    function updateQuery(mutator, { rerender = true } = {}) {
        const s = getSettings();
        const nextQ = deepClone(s.query);
        mutator(nextQ);
        onUpdateSettings({ query: nextQ });
        if (rerender) renderBody();
    }

    function renderFilterTab(body) {
        const s = getSettings();
        const q = s.query;
        if (activeBranchIdx >= q.branches.length) activeBranchIdx = 0;
        const br = q.branches[activeBranchIdx] || createEmptyBranch();
        const tags = metaCache?.tags || [];
        const libs = metaCache?.libraries || [];
        const albums = metaCache?.albums || [];
        const people = metaCache?.people || [];

        const filteredTags = tagSearchText.trim()
            ? tags.filter((t) => t.value.toLowerCase().includes(tagSearchText.trim().toLowerCase()))
            : tags;
        const sameSuffixMatches = tagSearchText.trim()
            ? tags.filter((t) => {
                const parts = t.value.split('/');
                const leaf = parts[parts.length - 1].toLowerCase();
                return leaf === tagSearchText.trim().toLowerCase();
            })
            : [];

        const filteredAlbums = albumSearchText.trim()
            ? albums.filter((a) => a.albumName.toLowerCase().includes(albumSearchText.trim().toLowerCase()))
            : albums;

        const filteredPeople = peopleSearchText.trim()
            ? people.filter((p) => p.name.toLowerCase().includes(peopleSearchText.trim().toLowerCase()))
            : people;

        body.innerHTML = `
            <div class="ig-split">
                <div class="ig-col-left">
                    <div class="ig-section">
                        <div class="ig-row-between">
                            <span class="ig-sec-title">快速载入 2284 筛选预设</span>
                            <button type="button" class="ig-btn ig-btn-xs" id="ig-btn-reset-filter">重置筛选</button>
                        </div>
                        <div class="ig-row">
                            <select id="ig-select-2284-preset">
                                <option value="">— 选择 2284 网页端保存的筛选预设 (${presets2284.length}) —</option>
                                ${presets2284.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}
                            </select>
                            <button type="button" class="ig-btn ig-btn-sm" id="ig-btn-load-2284">载入</button>
                        </div>
                    </div>

                    <div class="ig-section">
                        <div class="ig-sec-title">检索模式与排序</div>
                        <div class="ig-mode-group">
                            <button type="button" class="ig-pill ${q.mode === 'metadata' ? 'active' : ''}" data-qmode="metadata">标准元数据</button>
                            <button type="button" class="ig-pill ${q.mode === 'smart' ? 'active' : ''}" data-qmode="smart">AI 语义搜 (SigLIP2)</button>
                            <button type="button" class="ig-pill ${q.mode === 'random' ? 'active' : ''}" data-qmode="random">随机抽选</button>
                        </div>
                        ${q.mode === 'smart' ? `
                            <div class="ig-field">
                                <label>固定 AI 语义搜索词 ${s.smartDynamic.enabled ? '<span class="ig-tag-hint">当前已开启「动态 RP 提词」，本项仅作预览用</span>' : ''}</label>
                                <input type="text" id="ig-q-smart" value="${esc(q.smartQuery)}" placeholder="例如: cosplay girl smiling outdoor sunset" />
                            </div>
                        ` : ''}
                        ${q.mode === 'metadata' ? `
                            <div class="ig-row">
                                <select id="ig-q-order-field">
                                    <option value="fileCreatedAt" ${q.orderField === 'fileCreatedAt' ? 'selected' : ''}>按拍摄/创建时间</option>
                                    <option value="localDateTime" ${q.orderField === 'localDateTime' ? 'selected' : ''}>按本地时间</option>
                                    <option value="rating" ${q.orderField === 'rating' ? 'selected' : ''}>按评分 (星级)</option>
                                    <option value="fileSizeInBytes" ${q.orderField === 'fileSizeInBytes' ? 'selected' : ''}>按文件大小</option>
                                </select>
                                <select id="ig-q-order-dir">
                                    <option value="desc" ${q.orderDirection === 'desc' ? 'selected' : ''}>降序 (最新/最高)</option>
                                    <option value="asc" ${q.orderDirection === 'asc' ? 'selected' : ''}>升序 (最早/最低)</option>
                                </select>
                            </div>
                        ` : ''}
                        <label class="ig-check"><input type="checkbox" id="ig-q-archived" ${q.includeArchived ? 'checked' : ''} /> 包含已归档 (Archive) 资产</label>
                    </div>

                    <div class="ig-section">
                        <div class="ig-row-between">
                            <span class="ig-sec-title">OR 条件分支（分支内为 AND，分支间为 OR）</span>
                            <button type="button" class="ig-btn ig-btn-xs" id="ig-btn-add-branch">+ 新增 OR 分支</button>
                        </div>
                        <div class="ig-branch-tabs">
                            ${q.branches.map((_, idx) => `
                                <span class="ig-branch-tab ${idx === activeBranchIdx ? 'active' : ''}" data-branch="${idx}">
                                    分支 ${idx + 1}
                                    ${q.branches.length > 1 ? `<i class="fa-solid fa-xmark ig-branch-del" data-del-branch="${idx}" title="删除分支"></i>` : ''}
                                </span>
                            `).join('')}
                        </div>

                        <div class="ig-subblock">
                            <div class="ig-sub-title">外部图库 / 内部库（多选 OR）</div>
                            <div class="ig-chip-box">
                                ${libs.map((l) => {
                                    const active = (br.libraryIds || []).includes(l.id);
                                    return `<button type="button" class="ig-chip ${active ? 'ig-st-any' : ''}" data-lib="${esc(l.id)}">${esc(l.name)}</button>`;
                                }).join('') || '<span class="ig-muted">未加载图库列表</span>'}
                            </div>
                        </div>

                        <div class="ig-subblock">
                            <div class="ig-row-between">
                                <span class="ig-sub-title">标签（点击循环：<b class="c-any">蓝OR</b> → <b class="c-all">绿AND</b> → <b class="c-none">红NOT</b>）</span>
                                <span class="ig-muted">已选 ${(br.tagsAny.length + br.tagsAll.length + br.tagsNone.length)}</span>
                            </div>
                            <input type="text" id="ig-tag-search" value="${esc(tagSearchText)}" placeholder="搜索标签（如 鸣潮、原神、COS）..." />
                            ${sameSuffixMatches.length > 1 ? `
                                <div class="ig-batch-bar">
                                    <span>跨博主同名「${esc(tagSearchText.trim())}」(${sameSuffixMatches.length}个)：</span>
                                    <button type="button" class="ig-btn ig-btn-xs" data-batch-tag="any">全选 OR</button>
                                    <button type="button" class="ig-btn ig-btn-xs" data-batch-tag="none">全选 NOT</button>
                                    <button type="button" class="ig-btn ig-btn-xs" data-batch-tag="off">清除</button>
                                </div>
                            ` : ''}
                            <div class="ig-chip-box ig-chip-scroll" id="ig-tag-list">
                                ${filteredTags.slice(0, 160).map((t) => {
                                    const st = getTriState(br, 'tagsAny', 'tagsAll', 'tagsNone', t.id);
                                    return `<button type="button" class="ig-chip ig-st-${st}" data-tag="${esc(t.id)}">${esc(t.value)}</button>`;
                                }).join('') || '<span class="ig-muted">无匹配标签</span>'}
                                ${filteredTags.length > 160 ? `<span class="ig-muted">（还有 ${filteredTags.length - 160} 个标签，请输入关键词过滤）</span>` : ''}
                            </div>
                        </div>

                        <div class="ig-subblock">
                            <div class="ig-row-between">
                                <span class="ig-sub-title">相册（三态 OR / AND / NOT）</span>
                                <span class="ig-muted">已选 ${(br.albumsAny.length + br.albumsAll.length + br.albumsNone.length)}</span>
                            </div>
                            <input type="text" id="ig-album-search" value="${esc(albumSearchText)}" placeholder="过滤相册名..." />
                            <div class="ig-chip-box ig-chip-scroll">
                                ${filteredAlbums.map((a) => {
                                    const st = getTriState(br, 'albumsAny', 'albumsAll', 'albumsNone', a.id);
                                    return `<button type="button" class="ig-chip ig-st-${st}" data-album="${esc(a.id)}">${esc(a.albumName)} (${a.assetCount})</button>`;
                                }).join('') || '<span class="ig-muted">无匹配相册</span>'}
                            </div>
                        </div>

                        <div class="ig-subblock">
                            <div class="ig-row-between">
                                <span class="ig-sub-title">人物（三态 OR / AND / NOT）</span>
                                <span class="ig-muted">已选 ${(br.peopleAny.length + br.peopleAll.length + br.peopleNone.length)}</span>
                            </div>
                            <input type="text" id="ig-people-search" value="${esc(peopleSearchText)}" placeholder="过滤已命名人物..." />
                            <div class="ig-chip-box ig-chip-scroll">
                                ${filteredPeople.slice(0, 80).map((p) => {
                                    const st = getTriState(br, 'peopleAny', 'peopleAll', 'peopleNone', p.id);
                                    return `<button type="button" class="ig-chip ig-st-${st}" data-person="${esc(p.id)}">${esc(p.name)}</button>`;
                                }).join('') || '<span class="ig-muted">无命名人物</span>'}
                            </div>
                        </div>

                        <div class="ig-subblock ig-grid-2">
                            <div class="ig-field">
                                <label>媒体类型</label>
                                <select id="ig-b-type">
                                    <option value="ALL" ${br.mediaType === 'ALL' ? 'selected' : ''}>全部 (图片+视频+实况)</option>
                                    <option value="IMAGE" ${br.mediaType === 'IMAGE' ? 'selected' : ''}>仅图片 (含实况主图)</option>
                                    <option value="VIDEO" ${br.mediaType === 'VIDEO' ? 'selected' : ''}>仅视频</option>
                                    <option value="LIVE" ${br.mediaType === 'LIVE' ? 'selected' : ''}>仅实况图 (Live Photo)</option>
                                </select>
                            </div>
                            <div class="ig-field">
                                <label>收藏状态</label>
                                <select id="ig-b-fav">
                                    <option value="" ${br.isFavorite === null ? 'selected' : ''}>不限</option>
                                    <option value="true" ${br.isFavorite === true ? 'selected' : ''}>仅收藏 ❤️</option>
                                    <option value="false" ${br.isFavorite === false ? 'selected' : ''}>排除收藏</option>
                                </select>
                            </div>
                            <div class="ig-field">
                                <label>最低星级 (1-5⭐)</label>
                                <input type="number" id="ig-b-minr" min="1" max="5" value="${br.minRating ?? ''}" placeholder="不限" />
                            </div>
                            <div class="ig-field">
                                <label>最高星级 (1-5⭐)</label>
                                <input type="number" id="ig-b-maxr" min="1" max="5" value="${br.maxRating ?? ''}" placeholder="不限" />
                            </div>
                            <div class="ig-field">
                                <label>起始日期</label>
                                <input type="date" id="ig-b-after" value="${esc(br.takenAfter)}" />
                            </div>
                            <div class="ig-field">
                                <label>截止日期</label>
                                <input type="date" id="ig-b-before" value="${esc(br.takenBefore)}" />
                            </div>
                            <div class="ig-field">
                                <label>正文/简介包含</label>
                                <input type="text" id="ig-b-desclike" value="${esc(br.descriptionLike)}" placeholder="关键词..." />
                            </div>
                            <div class="ig-field">
                                <label>正文/简介排除</label>
                                <input type="text" id="ig-b-descnot" value="${esc(br.descriptionNotLike)}" placeholder="排除词..." />
                            </div>
                        </div>
                    </div>
                </div>

                <div class="ig-col-right">
                    <div class="ig-row-between ig-preview-head">
                        <span class="ig-sec-title">实时筛选结果预览 <span id="ig-preview-count" class="ig-muted"></span></span>
                        <button type="button" class="ig-btn ig-btn-primary ig-btn-sm" id="ig-btn-run-preview"><i class="fa-solid fa-magnifying-glass"></i> 刷新预览</button>
                    </div>
                    <div class="ig-preview-scroll">
                        <div class="ig-preview-grid" id="ig-preview-grid"></div>
                    </div>
                    <div class="ig-preview-foot" id="ig-preview-foot"></div>
                </div>
            </div>
        `;

        body.querySelector('#ig-btn-reset-filter')?.addEventListener('click', () => {
            activeBranchIdx = 0;
            onUpdateSettings({ query: { ...s.query, smartQuery: '', branches: [createEmptyBranch()] } });
            renderBody();
        });
        body.querySelector('#ig-btn-load-2284')?.addEventListener('click', () => {
            const id = body.querySelector('#ig-select-2284-preset')?.value;
            const found = presets2284.find((p) => p.id === id);
            if (!found || !found.query) return;
            activeBranchIdx = 0;
            const merged = mergeWithDefaults({ query: found.query }).query;
            onUpdateSettings({ query: merged });
            notify('ok', `已载入 2284 预设「${found.name}」`);
            renderBody();
            runPreview({ append: false });
        });
        body.querySelectorAll('[data-qmode]').forEach((btn) => {
            btn.addEventListener('click', () => updateQuery((nq) => { nq.mode = btn.dataset.qmode; }));
        });
        body.querySelector('#ig-q-smart')?.addEventListener('input', (e) => {
            updateQuery((nq) => { nq.smartQuery = e.target.value; }, { rerender: false });
        });
        body.querySelector('#ig-q-order-field')?.addEventListener('change', (e) => {
            updateQuery((nq) => { nq.orderField = e.target.value; }, { rerender: false });
        });
        body.querySelector('#ig-q-order-dir')?.addEventListener('change', (e) => {
            updateQuery((nq) => { nq.orderDirection = e.target.value; }, { rerender: false });
        });
        body.querySelector('#ig-q-archived')?.addEventListener('change', (e) => {
            updateQuery((nq) => { nq.includeArchived = e.target.checked; }, { rerender: false });
        });

        body.querySelector('#ig-btn-add-branch')?.addEventListener('click', () => {
            updateQuery((nq) => {
                nq.branches.push(createEmptyBranch());
                activeBranchIdx = nq.branches.length - 1;
            });
        });
        body.querySelectorAll('[data-branch]').forEach((el) => {
            el.addEventListener('click', (e) => {
                if (e.target.closest('[data-del-branch]')) return;
                activeBranchIdx = Number(el.dataset.branch) || 0;
                renderBody();
            });
        });
        body.querySelectorAll('[data-del-branch]').forEach((el) => {
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                const idx = Number(el.dataset.delBranch);
                updateQuery((nq) => {
                    if (nq.branches.length > 1) {
                        nq.branches.splice(idx, 1);
                        activeBranchIdx = Math.min(activeBranchIdx, nq.branches.length - 1);
                    }
                });
            });
        });

        body.querySelectorAll('[data-lib]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const lid = btn.dataset.lib;
                updateQuery((nq) => {
                    const b = nq.branches[activeBranchIdx];
                    b.libraryIds = b.libraryIds.includes(lid)
                        ? b.libraryIds.filter((x) => x !== lid)
                        : [...b.libraryIds, lid];
                });
            });
        });

        body.querySelector('#ig-tag-search')?.addEventListener('input', (e) => {
            tagSearchText = e.target.value;
            renderBody();
            const inp = body.querySelector('#ig-tag-search');
            if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
        });
        body.querySelectorAll('[data-batch-tag]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const targetState = btn.dataset.batchTag;
                updateQuery((nq) => {
                    const b = nq.branches[activeBranchIdx];
                    for (const t of sameSuffixMatches) {
                        setTriState(b, 'tagsAny', 'tagsAll', 'tagsNone', t.id, targetState);
                    }
                });
            });
        });
        body.querySelectorAll('[data-tag]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const tid = btn.dataset.tag;
                updateQuery((nq) => {
                    const b = nq.branches[activeBranchIdx];
                    const cur = getTriState(b, 'tagsAny', 'tagsAll', 'tagsNone', tid);
                    setTriState(b, 'tagsAny', 'tagsAll', 'tagsNone', tid, cycleTriState(cur));
                });
            });
        });

        body.querySelector('#ig-album-search')?.addEventListener('input', (e) => {
            albumSearchText = e.target.value;
            renderBody();
            const inp = body.querySelector('#ig-album-search');
            if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
        });
        body.querySelectorAll('[data-album]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const aid = btn.dataset.album;
                updateQuery((nq) => {
                    const b = nq.branches[activeBranchIdx];
                    const cur = getTriState(b, 'albumsAny', 'albumsAll', 'albumsNone', aid);
                    setTriState(b, 'albumsAny', 'albumsAll', 'albumsNone', aid, cycleTriState(cur));
                });
            });
        });

        body.querySelector('#ig-people-search')?.addEventListener('input', (e) => {
            peopleSearchText = e.target.value;
            renderBody();
            const inp = body.querySelector('#ig-people-search');
            if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
        });
        body.querySelectorAll('[data-person]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const pid = btn.dataset.person;
                updateQuery((nq) => {
                    const b = nq.branches[activeBranchIdx];
                    const cur = getTriState(b, 'peopleAny', 'peopleAll', 'peopleNone', pid);
                    setTriState(b, 'peopleAny', 'peopleAll', 'peopleNone', pid, cycleTriState(cur));
                });
            });
        });

        const bindBranchInput = (sel, key, transform = (v) => v, ev = 'change') => {
            body.querySelector(sel)?.addEventListener(ev, (e) => {
                updateQuery((nq) => { nq.branches[activeBranchIdx][key] = transform(e.target.value); }, { rerender: false });
            });
        };
        bindBranchInput('#ig-b-type', 'mediaType');
        bindBranchInput('#ig-b-fav', 'isFavorite', (v) => (v === '' ? null : v === 'true'));
        bindBranchInput('#ig-b-minr', 'minRating', (v) => (v === '' ? null : Math.max(1, Math.min(5, Number(v)))));
        bindBranchInput('#ig-b-maxr', 'maxRating', (v) => (v === '' ? null : Math.max(1, Math.min(5, Number(v)))));
        bindBranchInput('#ig-b-after', 'takenAfter');
        bindBranchInput('#ig-b-before', 'takenBefore');
        bindBranchInput('#ig-b-desclike', 'descriptionLike', (v) => v, 'input');
        bindBranchInput('#ig-b-descnot', 'descriptionNotLike', (v) => v, 'input');

        body.querySelector('#ig-btn-run-preview')?.addEventListener('click', () => runPreview({ append: false }));

        renderPreviewGrid();
    }

    function renderPreviewGrid() {
        if (!modalEl || activeTab !== 'filter') return;
        const grid = modalEl.querySelector('#ig-preview-grid');
        const foot = modalEl.querySelector('#ig-preview-foot');
        const cntEl = modalEl.querySelector('#ig-preview-count');
        if (!grid) return;

        const s = getSettings();
        const pinnedId = s.pinnedAsset?.id || '';

        if (cntEl) {
            cntEl.textContent = previewTotal !== null
                ? `(${previewItems.length} / ${previewTotal})`
                : (previewItems.length ? `(${previewItems.length})` : '');
        }

        if (previewLoading && previewItems.length === 0) {
            grid.innerHTML = `<div class="ig-empty"><i class="fa-solid fa-spinner fa-spin"></i> 正在检索 Immich...</div>`;
            if (foot) foot.innerHTML = '';
            return;
        }
        if (previewItems.length === 0) {
            grid.innerHTML = `<div class="ig-empty">点击上方「刷新预览」查看筛选命中结果，并可直接点选某张图设为固定图。</div>`;
            if (foot) foot.innerHTML = '';
            return;
        }

        grid.innerHTML = previewItems.map((it, idx) => {
            const thumb = resolveMediaUrl(s.serverUrl, it.thumbUrl || `/api/thumb/${it.id}`);
            const isPinned = it.id === pinnedId;
            return `
                <div class="ig-prev-card ${isPinned ? 'ig-pinned' : ''}" data-prev-idx="${idx}">
                    <img src="${esc(thumb)}" loading="lazy" alt="${esc(it.originalFileName || '')}" />
                    ${it.type === 'VIDEO' ? '<span class="ig-badge ig-badge-video">VID</span>' : ''}
                    ${it.isMotion ? '<span class="ig-badge ig-badge-live">LIVE</span>' : ''}
                    ${isPinned ? '<span class="ig-badge ig-badge-pin">已固定</span>' : ''}
                    <div class="ig-prev-overlay">
                        <button type="button" class="ig-btn ig-btn-xs" data-pin-idx="${idx}" title="设为固定图并切换到固定图模式">
                            <i class="fa-solid fa-thumbtack"></i> ${isPinned ? '已固定' : '设为固定'}
                        </button>
                    </div>
                </div>
            `;
        }).join('');

        grid.querySelectorAll('[data-prev-idx]').forEach((card) => {
            card.addEventListener('click', (e) => {
                if (e.target.closest('[data-pin-idx]')) return;
                const it = previewItems[Number(card.dataset.prevIdx)];
                if (it) onOpenLightbox({ matched: true, asset: it, effectiveQuery: s.query.smartQuery || '' });
            });
        });
        grid.querySelectorAll('[data-pin-idx]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const it = previewItems[Number(btn.dataset.pinIdx)];
                if (!it) return;
                onUpdateSettings({ pinnedAsset: deepClone(it), pickStrategy: 'pinned' });
                notify('ok', `已固定图片「${it.originalFileName || it.id}」并切换为「固定某张图片」策略`);
                renderPreviewGrid();
            });
        });

        if (foot) {
            foot.innerHTML = previewNextCursor
                ? `<button type="button" class="ig-btn ig-btn-sm" id="ig-btn-load-more" ${previewLoading ? 'disabled' : ''}>加载更多...</button>`
                : '';
            foot.querySelector('#ig-btn-load-more')?.addEventListener('click', () => runPreview({ append: true }));
        }
    }

    function renderStrategyTab(body) {
        const s = getSettings();
        const sd = s.smartDynamic;
        const llm = sd.llm;
        const pinned = s.pinnedAsset;

        body.innerHTML = `
            <div class="ig-stack">
                <div class="ig-section">
                    <div class="ig-sec-title">图片选择策略</div>
                    <div class="ig-radio-cards">
                        <label class="ig-radio-card ${s.pickStrategy === 'first' ? 'active' : ''}">
                            <input type="radio" name="ig-strategy" value="first" ${s.pickStrategy === 'first' ? 'checked' : ''} />
                            <div>
                                <b>固定使用搜索结果第 1 张</b>
                                <div class="ig-muted">最精准匹配（推荐配合「动态 AI 语义搜」使用）</div>
                            </div>
                        </label>
                        <label class="ig-radio-card ${s.pickStrategy === 'random_top_n' ? 'active' : ''}">
                            <input type="radio" name="ig-strategy" value="random_top_n" ${s.pickStrategy === 'random_top_n' ? 'checked' : ''} />
                            <div>
                                <b>从搜索结果前 N 张中随机选 1 张</b>
                                <div class="ig-muted">兼顾相关度与新鲜感，自动尽量避开最近几轮已出过的图</div>
                            </div>
                        </label>
                        <label class="ig-radio-card ${s.pickStrategy === 'pinned' ? 'active' : ''}">
                            <input type="radio" name="ig-strategy" value="pinned" ${s.pickStrategy === 'pinned' ? 'checked' : ''} />
                            <div>
                                <b>固定为某张用户指定的图片</b>
                                <div class="ig-muted">每轮固定展示你锁定的那张图/视频，零延迟</div>
                            </div>
                        </label>
                    </div>

                    ${s.pickStrategy === 'random_top_n' ? `
                        <div class="ig-grid-2 ig-mt">
                            <div class="ig-field">
                                <label>随机池大小 N（前 N 个结果中抽取）</label>
                                <input type="number" id="ig-s-topn" min="1" max="500" value="${s.randomTopN}" />
                            </div>
                            <div class="ig-field">
                                <label>防连续重复记忆轮数（0 = 不去重）</label>
                                <input type="number" id="ig-s-avoid" min="0" max="100" value="${s.avoidRepeatCount}" />
                            </div>
                        </div>
                    ` : ''}

                    ${s.pickStrategy === 'pinned' ? `
                        <div class="ig-pinned-box ig-mt">
                            ${pinned ? `
                                <img src="${esc(resolveMediaUrl(s.serverUrl, pinned.thumbUrl || `/api/thumb/${pinned.id}`))}" alt="" />
                                <div class="ig-pinned-info">
                                    <div><b>${esc(pinned.originalFileName || pinned.id)}</b></div>
                                    <div class="ig-muted">ID: ${esc(pinned.id)} · ${esc(pinned.type || 'IMAGE')}</div>
                                    <div class="ig-row ig-mt-sm">
                                        <button type="button" class="ig-btn ig-btn-xs" id="ig-btn-goto-pick">更换固定图</button>
                                        <button type="button" class="ig-btn ig-btn-xs ig-btn-danger" id="ig-btn-clear-pin">清除固定图</button>
                                    </div>
                                </div>
                            ` : `
                                <div class="ig-muted">尚未选择固定图。<button type="button" class="ig-btn ig-btn-xs" id="ig-btn-goto-pick">去「筛选与预览」点选一张</button></div>
                            `}
                        </div>
                    ` : ''}
                </div>

                <div class="ig-section">
                    <div class="ig-row-between">
                        <span class="ig-sec-title">AI 语义模式 · 动态正文提词（正则 → 本地 LLM → 拼底词）</span>
                        <label class="ig-check">
                            <input type="checkbox" id="ig-sd-enable" ${sd.enabled ? 'checked' : ''} />
                            <b>启用动态 RP 提词</b>
                        </label>
                    </div>
                    <div class="ig-muted ig-mb">仅当「筛选与预览」的检索模式为 <b>AI 语义搜 (SigLIP2)</b> 时生效；关闭时使用固定的语义搜索词。</div>

                    <div class="ig-grid-2">
                        <div class="ig-field">
                            <label>固定底词（可选，与动态词自动拼接）</label>
                            <input type="text" id="ig-sd-base" value="${esc(sd.baseKeywords)}" placeholder="例如: cosplay, portrait" />
                        </div>
                        <div class="ig-field">
                            <label>固定底词拼接位置</label>
                            <select id="ig-sd-pos">
                                <option value="prefix" ${sd.basePosition === 'prefix' ? 'selected' : ''}>拼在前面（底词, 动态词）</option>
                                <option value="suffix" ${sd.basePosition === 'suffix' ? 'selected' : ''}>拼在后面（动态词, 底词）</option>
                            </select>
                        </div>
                    </div>

                    <div class="ig-grid-2 ig-mt">
                        <div class="ig-field">
                            <label>第一步：排除正则（每行一条，先剔除思维链/状态栏）</label>
                            <textarea id="ig-sd-exclude" rows="4">${esc((sd.excludeRegexes || []).join('\n'))}</textarea>
                        </div>
                        <div class="ig-field">
                            <label>第二步：正文提取正则（可选，留空则用排除后全文）</label>
                            <input type="text" id="ig-sd-extract" value="${esc(sd.extractRegex)}" placeholder="例如: <content>([\\s\\S]*?)</content>" />
                            <label class="ig-mt-sm">未匹配提取正则时</label>
                            <select id="ig-sd-fallback">
                                <option value="cleaned" ${sd.extractFallback === 'cleaned' ? 'selected' : ''}>回退使用排除后的完整正文</option>
                                <option value="skip" ${sd.extractFallback === 'skip' ? 'selected' : ''}>跳过本轮搜图（显示兜底提示图）</option>
                            </select>
                        </div>
                    </div>

                    <div class="ig-subblock ig-mt">
                        <div class="ig-row-between">
                            <span class="ig-sub-title">第三步：提词模型设置（统一经 2284 后端代理调用）</span>
                            <div class="ig-row">
                                <button type="button" class="ig-btn ig-btn-xs" id="ig-llm-preset-ollama">填本地 Ollama</button>
                                <button type="button" class="ig-btn ig-btn-xs" id="ig-llm-preset-omni">填 OmniRoute</button>
                                <button type="button" class="ig-btn ig-btn-xs" id="ig-llm-check"><i class="fa-solid fa-plug"></i> 检测连接</button>
                            </div>
                        </div>
                        <div class="ig-grid-2 ig-mt-sm">
                            <div class="ig-field">
                                <label>模型服务地址（从 2284 容器视角访问）</label>
                                <input type="text" id="ig-llm-url" value="${esc(llm.baseUrl)}" placeholder="http://host.docker.internal:11434" />
                            </div>
                            <div class="ig-field">
                                <label>模型名称</label>
                                <input type="text" id="ig-llm-model" list="ig-llm-datalist" value="${esc(llm.model)}" placeholder="hf.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF:Q4_K_M" />
                                <datalist id="ig-llm-datalist">${llmModels.map((m) => `<option value="${esc(m)}"></option>`).join('')}</datalist>
                            </div>
                            <div class="ig-field">
                                <label>API Key（本地 Ollama 留空即可）</label>
                                <input type="password" id="ig-llm-key" value="${esc(llm.apiKey)}" placeholder="可选" />
                            </div>
                            <div class="ig-row">
                                <div class="ig-field">
                                    <label>Keep-Alive 驻留</label>
                                    <input type="text" id="ig-llm-ka" value="${esc(llm.keepAlive)}" placeholder="1h" />
                                </div>
                                <div class="ig-field">
                                    <label>温度</label>
                                    <input type="number" id="ig-llm-temp" step="0.1" min="0" max="1.5" value="${llm.temperature}" />
                                </div>
                            </div>
                        </div>
                        <label class="ig-check ig-mt-sm">
                            <input type="checkbox" id="ig-llm-nothink" ${llm.disableThinking !== false ? 'checked' : ''} />
                            关闭思考模式（<code>think: false</code>，确保直接输出视觉词）
                        </label>
                        <div class="ig-field ig-mt-sm">
                            <div class="ig-row-between">
                                <label>提词 System Prompt（针对 SigLIP2 64-token 优化）</label>
                                <button type="button" class="ig-btn ig-btn-xs" id="ig-llm-reset-prompt">恢复默认 Prompt</button>
                            </div>
                            <textarea id="ig-llm-prompt" rows="4">${esc(llm.systemPrompt)}</textarea>
                        </div>
                    </div>

                    <div class="ig-subblock ig-mt">
                        <div class="ig-row-between">
                            <span class="ig-sub-title">实时提词测试箱</span>
                            <button type="button" class="ig-btn ig-btn-primary ig-btn-xs" id="ig-btn-test-kw"><i class="fa-solid fa-play"></i> 测试正则 & 提词</button>
                        </div>
                        <textarea id="ig-test-input" rows="3" placeholder="粘贴一段示例 RP 回复文本（可包含 <think> 或状态栏）来测试提取与提词效果...">${esc(testInputText)}</textarea>
                        ${testResult ? (() => {
                            const fullText = testResult.extractedText || '';
                            const fullLen = fullText.length;
                            const needsFold = fullLen > 200;
                            const displayText = (!needsFold || testExtractedExpanded) ? (fullText || '(空)') : `${fullText.slice(0, 200)}…`;
                            return `
                            <div class="ig-test-out">
                                <div class="ig-test-extracted-head">
                                    <b>提取正文（共 ${fullLen} 字${fullLen > 3000 ? ' · 发送模型时取末尾 3000 字' : ''}）：</b>
                                    ${needsFold ? `<button type="button" class="ig-btn ig-btn-xs" id="ig-btn-toggle-extracted">${testExtractedExpanded ? '收起' : '展开完整正文'}</button>` : ''}
                                </div>
                                <div class="ig-test-extracted-body ${testExtractedExpanded ? 'ig-expanded' : ''}">${esc(displayText)}</div>
                                <div><b>模型视觉词：</b><span class="c-all">${esc(testResult.dynamicKeywords || '(空)')}</span></div>
                                <div><b>最终搜图词：</b><span class="c-any">${esc(testResult.effectiveQuery || '(空)')}</span> ${testResult.elapsedMs ? `<span class="ig-muted">(${testResult.elapsedMs}ms)</span>` : ''}</div>
                                ${testResult.warning ? `<div class="c-warn">提示: ${esc(testResult.warning)}</div>` : ''}
                            </div>
                            `;
                        })() : ''}
                    </div>
                </div>
            </div>
        `;

        body.querySelectorAll('input[name="ig-strategy"]').forEach((r) => {
            r.addEventListener('change', () => {
                onUpdateSettings({ pickStrategy: r.value });
                renderBody();
            });
        });
        body.querySelector('#ig-s-topn')?.addEventListener('change', (e) => {
            onUpdateSettings({ randomTopN: Math.max(1, Math.min(500, Number(e.target.value) || 10)) });
        });
        body.querySelector('#ig-s-avoid')?.addEventListener('change', (e) => {
            onUpdateSettings({ avoidRepeatCount: Math.max(0, Math.min(100, Number(e.target.value) || 0)) });
        });
        body.querySelector('#ig-btn-goto-pick')?.addEventListener('click', () => {
            activeTab = 'filter';
            modalEl.querySelectorAll('.ig-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'filter'));
            renderBody();
            if (previewItems.length === 0) runPreview({ append: false });
        });
        body.querySelector('#ig-btn-clear-pin')?.addEventListener('click', () => {
            onUpdateSettings({ pinnedAsset: null });
            renderBody();
        });

        const patchSd = (mutator, rerender = false) => {
            const cur = deepClone(getSettings().smartDynamic);
            mutator(cur);
            onUpdateSettings({ smartDynamic: cur });
            if (rerender) renderBody();
        };
        body.querySelector('#ig-sd-enable')?.addEventListener('change', (e) => patchSd((x) => { x.enabled = e.target.checked; }, false));
        body.querySelector('#ig-sd-base')?.addEventListener('input', (e) => patchSd((x) => { x.baseKeywords = e.target.value; }));
        body.querySelector('#ig-sd-pos')?.addEventListener('change', (e) => patchSd((x) => { x.basePosition = e.target.value; }));
        body.querySelector('#ig-sd-exclude')?.addEventListener('input', (e) => {
            const lines = e.target.value.split('\n').map((l) => l.trim()).filter(Boolean);
            patchSd((x) => { x.excludeRegexes = lines; });
        });
        body.querySelector('#ig-sd-extract')?.addEventListener('input', (e) => patchSd((x) => { x.extractRegex = e.target.value; }));
        body.querySelector('#ig-sd-fallback')?.addEventListener('change', (e) => patchSd((x) => { x.extractFallback = e.target.value; }));
        body.querySelector('#ig-llm-url')?.addEventListener('input', (e) => patchSd((x) => { x.llm.baseUrl = e.target.value; }));
        body.querySelector('#ig-llm-model')?.addEventListener('input', (e) => patchSd((x) => { x.llm.model = e.target.value; }));
        body.querySelector('#ig-llm-key')?.addEventListener('input', (e) => patchSd((x) => { x.llm.apiKey = e.target.value; }));
        body.querySelector('#ig-llm-ka')?.addEventListener('input', (e) => patchSd((x) => { x.llm.keepAlive = e.target.value; }));
        body.querySelector('#ig-llm-temp')?.addEventListener('change', (e) => patchSd((x) => { x.llm.temperature = Number(e.target.value) || 0.3; }));
        body.querySelector('#ig-llm-nothink')?.addEventListener('change', (e) => patchSd((x) => { x.llm.disableThinking = e.target.checked; }));
        body.querySelector('#ig-llm-prompt')?.addEventListener('input', (e) => patchSd((x) => { x.llm.systemPrompt = e.target.value; }));

        body.querySelector('#ig-llm-reset-prompt')?.addEventListener('click', () => {
            patchSd((x) => {
                x.llm.systemPrompt = DEFAULT_SYSTEM_PROMPT;
                x.excludeRegexes = [...DEFAULT_EXCLUDE_REGEXES];
            }, true);
        });
        body.querySelector('#ig-llm-preset-ollama')?.addEventListener('click', () => {
            patchSd((x) => {
                x.llm.baseUrl = 'http://host.docker.internal:11434';
                x.llm.model = 'hf.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF:Q4_K_M';
                x.llm.apiKey = '';
                x.llm.keepAlive = '1h';
                x.llm.disableThinking = true;
            }, true);
        });
        body.querySelector('#ig-llm-preset-omni')?.addEventListener('click', () => {
            patchSd((x) => {
                x.llm.baseUrl = 'http://host.docker.internal:20128/v1';
                x.llm.model = 'openrouter/deepseek/deepseek-v4.1-flash';
            }, true);
        });
        body.querySelector('#ig-llm-check')?.addEventListener('click', async () => {
            const curLlm = getSettings().smartDynamic.llm;
            notify('info', '正在检测提词模型服务...');
            try {
                const res = await api.llmHealth(curLlm);
                if (res.ok) {
                    llmModels = res.models || [];
                    notify('ok', `连接成功 (${res.provider})，可用模型 ${llmModels.length} 个${res.hasTargetModel ? `，目标模型 ${res.targetModel} 已就绪` : `（未发现 ${res.targetModel}）`}`);
                    renderBody();
                } else {
                    notify('error', `连接失败: ${res.error || '未知错误'}`);
                }
            } catch (err) {
                notify('error', `检测异常: ${err.message}`);
            }
        });

        body.querySelector('#ig-test-input')?.addEventListener('input', (e) => {
            testInputText = e.target.value;
        });
        body.querySelector('#ig-btn-test-kw')?.addEventListener('click', async () => {
            const curSd = getSettings().smartDynamic;
            if (!testInputText.trim()) {
                notify('error', '请先粘贴一段示例 RP 正文');
                return;
            }
            notify('info', '正在调用 2284 后端测试正则与提词...');
            const t0 = performance.now();
            try {
                const res = await api.testKeywords({
                    rawText: testInputText,
                    excludeRegexes: curSd.excludeRegexes,
                    extractRegex: curSd.extractRegex,
                    extractFallback: curSd.extractFallback,
                    baseKeywords: curSd.baseKeywords,
                    basePosition: curSd.basePosition,
                    llm: curSd.llm,
                });
                testResult = { ...res, elapsedMs: Math.round(performance.now() - t0) };
                testExtractedExpanded = false;
                notify(res.ok ? 'ok' : 'error', res.ok ? `提词成功 (${testResult.elapsedMs}ms)` : (res.warning || '提词未返回结果'));
                renderBody();
            } catch (err) {
                notify('error', `提词测试失败: ${err.message}`);
            }
        });
        body.querySelector('#ig-btn-toggle-extracted')?.addEventListener('click', () => {
            testExtractedExpanded = !testExtractedExpanded;
            renderBody();
        });
    }

    function renderDisplayTab(body) {
        const s = getSettings();
        body.innerHTML = `
            <div class="ig-stack">
                <div class="ig-section">
                    <div class="ig-sec-title">插件预设管理（跨设备保存在 2284 服务端，随时切换）</div>
                    <div class="ig-row">
                        <input type="text" id="ig-prof-name" value="${esc(s.activeProfileName || '')}" placeholder="输入预设名称（如：爪琊-动态语义 / 简言-随机精选）" />
                        <button type="button" class="ig-btn ig-btn-primary ig-btn-sm" id="ig-btn-save-prof">保存当前为预设</button>
                    </div>
                    <div class="ig-prof-list ig-mt-sm">
                        ${rpProfiles.length ? rpProfiles.map((p) => `
                            <div class="ig-prof-item ${s.activeProfileName === p.name ? 'active' : ''}">
                                <div>
                                    <b>${esc(p.name)}</b>
                                    <span class="ig-muted"> · 更新于 ${esc(p.updatedAt || p.createdAt || '')}</span>
                                </div>
                                <div class="ig-row">
                                    <button type="button" class="ig-btn ig-btn-xs ig-btn-primary" data-apply-prof="${esc(p.id)}">应用</button>
                                    <button type="button" class="ig-btn ig-btn-xs ig-btn-danger" data-del-prof="${esc(p.id)}">删除</button>
                                </div>
                            </div>
                        `).join('') : '<div class="ig-muted">暂无保存的插件预设</div>'}
                    </div>
                </div>

                <div class="ig-section">
                    <div class="ig-sec-title">展示形态与播放设置</div>
                    <div class="ig-grid-2">
                        <div class="ig-field">
                            <label>展示位置模式</label>
                            <select id="ig-d-mode">
                                <option value="bubble" ${s.displayMode === 'bubble' ? 'selected' : ''}>方案 A：消息气泡内嵌（默认，每轮各自保留）</option>
                                <option value="floating" ${s.displayMode === 'floating' ? 'selected' : ''}>方案 B：固定悬浮展示框（可拖拽，随轮次刷新）</option>
                            </select>
                        </div>
                        <div class="ig-field">
                            <label>气泡内嵌位置</label>
                            <select id="ig-d-bpos">
                                <option value="top" ${s.bubblePosition === 'top' ? 'selected' : ''}>回复正文上方（头部，默认）</option>
                                <option value="bottom" ${s.bubblePosition === 'bottom' ? 'selected' : ''}>回复正文下方（尾部）</option>
                            </select>
                        </div>
                        <div class="ig-field">
                            <label>气泡内最大高度 (px)</label>
                            <input type="number" id="ig-d-maxh" min="180" max="900" value="${s.bubbleMaxHeight}" />
                        </div>
                        <div class="ig-field">
                            <label>图片加载画质</label>
                            <select id="ig-d-qual">
                                <option value="preview" ${s.imageQuality === 'preview' ? 'selected' : ''}>高清预览图 (1440p，秒开省流量)</option>
                                <option value="original" ${s.imageQuality === 'original' ? 'selected' : ''}>无损原图</option>
                            </select>
                        </div>
                        <div class="ig-field">
                            <label>Swipe 重生成 / 切换分支行为</label>
                            <select id="ig-d-swipe">
                                <option value="reroll" ${s.swipeBehavior === 'reroll' ? 'selected' : ''}>跟随重抽（每个分支独立记住对应配图）</option>
                                <option value="keep" ${s.swipeBehavior === 'keep' ? 'selected' : ''}>锁定楼层原图不变</option>
                            </select>
                        </div>
                        <div class="ig-field">
                            <label>视频播放策略</label>
                            <label class="ig-check ig-mt-sm">
                                <input type="checkbox" id="ig-d-vauto" ${s.videoAutoplay !== false ? 'checked' : ''} />
                                视口内自动静音循环播放（滚出屏幕自动暂停）
                            </label>
                        </div>
                    </div>
                </div>

                <div class="ig-section">
                    <div class="ig-sec-title">2284 后端服务连接（支持 Tailscale 内外网通用）</div>
                    <div class="ig-row">
                        <input type="text" id="ig-d-server" value="${esc(s.serverUrl)}" placeholder="${esc(DEFAULT_SERVER_URL)}" />
                        <button type="button" class="ig-btn ig-btn-sm" id="ig-btn-test-server">测试连接</button>
                    </div>
                    <label class="ig-check ig-mt-sm">
                        <input type="checkbox" id="ig-d-topbar" ${s.showTopBarButton !== false ? 'checked' : ''} />
                        在酒馆顶部导航栏显示快捷入口图标
                    </label>
                </div>
            </div>
        `;

        body.querySelector('#ig-btn-save-prof')?.addEventListener('click', async () => {
            const name = body.querySelector('#ig-prof-name')?.value?.trim();
            if (!name) {
                notify('error', '请填写预设名称');
                return;
            }
            try {
                const snap = extractProfileSnapshot(getSettings());
                await api.saveProfile(name, snap);
                const list = await api.listProfiles();
                rpProfiles = list?.profiles || [];
                onUpdateSettings({ activeProfileName: name });
                notify('ok', `已保存预设「${name}」`);
                renderBody();
            } catch (err) {
                notify('error', `保存预设失败: ${err.message}`);
            }
        });
        body.querySelectorAll('[data-apply-prof]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const p = rpProfiles.find((x) => x.id === btn.dataset.applyProf);
                if (!p || !p.config) return;
                onApplyProfile(p.name, p.config);
                notify('ok', `已切换至预设「${p.name}」`);
                renderBody();
            });
        });
        body.querySelectorAll('[data-del-prof]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const pid = btn.dataset.delProf;
                try {
                    await api.deleteProfile(pid);
                    rpProfiles = rpProfiles.filter((x) => x.id !== pid);
                    notify('ok', '已删除预设');
                    renderBody();
                } catch (err) {
                    notify('error', `删除失败: ${err.message}`);
                }
            });
        });

        body.querySelector('#ig-d-mode')?.addEventListener('change', (e) => onUpdateSettings({ displayMode: e.target.value }));
        body.querySelector('#ig-d-bpos')?.addEventListener('change', (e) => onUpdateSettings({ bubblePosition: e.target.value }));
        body.querySelector('#ig-d-maxh')?.addEventListener('change', (e) => onUpdateSettings({ bubbleMaxHeight: Math.max(180, Math.min(900, Number(e.target.value) || 420)) }));
        body.querySelector('#ig-d-qual')?.addEventListener('change', (e) => onUpdateSettings({ imageQuality: e.target.value }));
        body.querySelector('#ig-d-swipe')?.addEventListener('change', (e) => onUpdateSettings({ swipeBehavior: e.target.value }));
        body.querySelector('#ig-d-vauto')?.addEventListener('change', (e) => onUpdateSettings({ videoAutoplay: e.target.checked }));
        body.querySelector('#ig-d-server')?.addEventListener('change', (e) => {
            onUpdateSettings({ serverUrl: e.target.value.trim() || DEFAULT_SERVER_URL });
            metaCache = null;
        });
        body.querySelector('#ig-d-topbar')?.addEventListener('change', (e) => onUpdateSettings({ showTopBarButton: e.target.checked }));
        body.querySelector('#ig-btn-test-server')?.addEventListener('click', () => loadServerData({ force: true }));
    }

    function renderBody() {
        if (!modalEl || !openState) return;
        syncHeaderMaster();
        const body = modalEl.querySelector('#ig-modal-body');
        if (!body) return;
        if (activeTab === 'filter') renderFilterTab(body);
        else if (activeTab === 'strategy') renderStrategyTab(body);
        else renderDisplayTab(body);
    }

    function open() {
        const el = ensureModal();
        el.classList.add('ig-open');
        openState = true;
        onOpenChange?.(true);
        renderBody();
        loadServerData({ force: !metaCache });
    }

    function close() {
        if (modalEl) modalEl.classList.remove('ig-open');
        openState = false;
        onOpenChange?.(false);
    }

    function dispose() {
        modalEl?.remove();
        modalEl = null;
        openState = false;
    }

    return {
        open,
        close,
        toggle: () => (openState ? close() : open()),
        isOpen: () => openState,
        refresh: () => renderBody(),
        dispose,
    };
}
