import {
    createDefaultQuery,
    createEmptyBranch,
    deepClone,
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

export function createAssetPickerModal({
    api,
    getSettings,
    onSelectAsset,
    onOpenLightbox,
}) {
    let backdropEl = null;
    let openState = false;
    let targetMesId = null;
    let currentAssetId = '';
    let draftQuery = createDefaultQuery();
    let activeBranchIdx = 0;

    let metaCache = null;
    let presets2284 = [];
    let items = [];
    let totalCount = null;
    let nextCursor = null;
    let loading = false;
    let tagSearch = '';
    let albumSearch = '';
    let peopleSearch = '';
    let statusState = { type: 'info', text: '' };
    let onKeyHandler = null;

    function notify(type, text) {
        statusState = { type, text };
        const el = backdropEl?.querySelector('#ig-picker-status');
        if (el) {
            el.className = `ig-status ig-status-${type}`;
            el.textContent = text;
            el.style.display = text ? 'block' : 'none';
        }
    }

    async function loadMeta({ force = false } = {}) {
        if (!force && metaCache) return;
        try {
            notify('info', '正在拉取 2284 标签/相册/人物与预设...');
            const [meta, p2284] = await Promise.all([
                api.getMeta(),
                api.list2284Presets().catch(() => ({ presets: [] })),
            ]);
            metaCache = meta;
            presets2284 = p2284?.presets || [];
            notify('ok', `已连接 2284（${meta.tags?.length || 0} 标签 · ${meta.albums?.length || 0} 相册）`);
            renderBody();
        } catch (err) {
            notify('error', `无法连接 2284 服务 (${api.baseUrl()}): ${err.message}`);
        }
    }

    async function runSearch({ append = false } = {}) {
        loading = true;
        renderGrid();
        try {
            const q = deepClone(draftQuery);
            q.pageSize = 36;
            q.cursor = append ? nextCursor : null;
            const resp = await api.searchPreview(q);
            const batch = resp?.items || [];
            items = append ? [...items, ...batch] : batch;
            if (resp?.total !== null && resp?.total !== undefined) {
                totalCount = resp.total;
            } else if (!append) {
                totalCount = null;
            }
            nextCursor = resp?.nextCursor || null;
            if (resp?.note) {
                notify('info', resp.note);
            } else {
                notify('ok', `已加载 ${items.length} 项${totalCount !== null ? `（共命中 ${totalCount} 项）` : ''} — 点击任意图片即可替换本轮配图`);
            }
        } catch (err) {
            notify('error', `检索失败: ${err.message}`);
        } finally {
            loading = false;
            renderGrid();
        }
    }

    function ensureBackdrop() {
        if (backdropEl && document.body.contains(backdropEl)) return backdropEl;
        const wrap = document.createElement('div');
        wrap.id = 'ig-picker-backdrop';
        wrap.className = 'ig-modal-backdrop ig-picker-backdrop';
        wrap.innerHTML = `
            <div class="ig-modal ig-picker-modal" role="dialog" aria-label="手动更换本轮配图">
                <div class="ig-modal-head">
                    <div class="ig-head-left">
                        <span class="ig-head-title"><i class="fa-solid fa-images"></i> 手动更换本轮配图 <span id="ig-picker-mes-tag" class="ig-picker-tag"></span></span>
                    </div>
                    <div class="ig-head-right">
                        <button type="button" class="ig-btn ig-btn-sm" id="ig-picker-use-current" title="载入插件当前的默认筛选条件">继承当前筛选</button>
                        <button type="button" class="ig-btn ig-btn-sm" id="ig-picker-clear-all" title="清空所有筛选条件以浏览全图库">全库浏览</button>
                        <button type="button" class="ig-btn ig-btn-sm" id="ig-picker-close" title="关闭"><i class="fa-solid fa-xmark"></i></button>
                    </div>
                </div>
                <div id="ig-picker-status" class="ig-status" style="display:none"></div>
                <div class="ig-modal-body" id="ig-picker-body"></div>
            </div>
        `;

        wrap.addEventListener('click', (e) => {
            if (e.target === wrap) close();
        });
        wrap.querySelector('#ig-picker-close')?.addEventListener('click', () => close());
        wrap.querySelector('#ig-picker-use-current')?.addEventListener('click', () => {
            draftQuery = deepClone(getSettings().query);
            activeBranchIdx = 0;
            renderBody();
            runSearch({ append: false });
        });
        wrap.querySelector('#ig-picker-clear-all')?.addEventListener('click', () => {
            draftQuery = createDefaultQuery();
            activeBranchIdx = 0;
            renderBody();
            runSearch({ append: false });
        });

        document.body.appendChild(wrap);
        backdropEl = wrap;
        return wrap;
    }

    function updateDraft(mutator, { rerender = true } = {}) {
        mutator(draftQuery);
        if (rerender) renderBody();
    }

    function renderBody() {
        if (!backdropEl || !openState) return;
        const tagEl = backdropEl.querySelector('#ig-picker-mes-tag');
        if (tagEl) {
            tagEl.textContent = targetMesId !== null && targetMesId !== undefined ? `楼层 #${targetMesId}` : '最新回复';
        }
        const body = backdropEl.querySelector('#ig-picker-body');
        if (!body) return;

        if (!Array.isArray(draftQuery.branches) || draftQuery.branches.length === 0) {
            draftQuery.branches = [createEmptyBranch()];
        }
        if (activeBranchIdx >= draftQuery.branches.length) activeBranchIdx = 0;
        const br = draftQuery.branches[activeBranchIdx];
        const tags = metaCache?.tags || [];
        const libs = metaCache?.libraries || [];
        const albums = metaCache?.albums || [];
        const people = metaCache?.people || [];

        const filteredTags = tagSearch.trim()
            ? tags.filter((t) => t.value.toLowerCase().includes(tagSearch.trim().toLowerCase()))
            : tags;
        const sameSuffixMatches = tagSearch.trim()
            ? tags.filter((t) => {
                const parts = t.value.split('/');
                return parts[parts.length - 1].toLowerCase() === tagSearch.trim().toLowerCase();
            })
            : [];
        const filteredAlbums = albumSearch.trim()
            ? albums.filter((a) => a.albumName.toLowerCase().includes(albumSearch.trim().toLowerCase()))
            : albums;
        const filteredPeople = peopleSearch.trim()
            ? people.filter((p) => p.name.toLowerCase().includes(peopleSearch.trim().toLowerCase()))
            : people;

        body.innerHTML = `
            <div class="ig-split ig-picker-split">
                <div class="ig-col-left">
                    <div class="ig-section">
                        <div class="ig-row-between">
                            <span class="ig-sec-title">临时筛选（不影响插件全局配置）</span>
                            <button type="button" class="ig-btn ig-btn-primary ig-btn-xs" id="ig-pk-go-top"><i class="fa-solid fa-magnifying-glass"></i> 搜索</button>
                        </div>
                        <div class="ig-row ig-mt-sm">
                            <select id="ig-pk-preset">
                                <option value="">— 快速载入 2284 预设 (${presets2284.length}) —</option>
                                ${presets2284.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}
                            </select>
                            <button type="button" class="ig-btn ig-btn-sm" id="ig-pk-load-preset">载入</button>
                        </div>
                    </div>

                    <div class="ig-section">
                        <div class="ig-mode-group">
                            <button type="button" class="ig-pill ${draftQuery.mode === 'metadata' ? 'active' : ''}" data-pk-mode="metadata">标准元数据</button>
                            <button type="button" class="ig-pill ${draftQuery.mode === 'smart' ? 'active' : ''}" data-pk-mode="smart">AI 语义搜</button>
                            <button type="button" class="ig-pill ${draftQuery.mode === 'random' ? 'active' : ''}" data-pk-mode="random">随机抽选</button>
                        </div>
                        ${draftQuery.mode === 'smart' ? `
                            <div class="ig-field">
                                <label>AI 语义搜索词（回车立即搜）</label>
                                <input type="text" id="ig-pk-smart" value="${esc(draftQuery.smartQuery || '')}" placeholder="输入画面描述词，如 girl smiling sunset..." />
                            </div>
                        ` : ''}
                        ${draftQuery.mode === 'metadata' ? `
                            <div class="ig-row">
                                <select id="ig-pk-order-field">
                                    <option value="fileCreatedAt" ${draftQuery.orderField === 'fileCreatedAt' ? 'selected' : ''}>按拍摄/创建时间</option>
                                    <option value="localDateTime" ${draftQuery.orderField === 'localDateTime' ? 'selected' : ''}>按本地时间</option>
                                    <option value="rating" ${draftQuery.orderField === 'rating' ? 'selected' : ''}>按评分 (星级)</option>
                                    <option value="fileSizeInBytes" ${draftQuery.orderField === 'fileSizeInBytes' ? 'selected' : ''}>按文件大小</option>
                                </select>
                                <select id="ig-pk-order-dir">
                                    <option value="desc" ${draftQuery.orderDirection === 'desc' ? 'selected' : ''}>降序</option>
                                    <option value="asc" ${draftQuery.orderDirection === 'asc' ? 'selected' : ''}>升序</option>
                                </select>
                            </div>
                        ` : ''}
                    </div>

                    <div class="ig-section">
                        <div class="ig-row-between">
                            <span class="ig-sec-title">条件筛选</span>
                            <button type="button" class="ig-btn ig-btn-xs" id="ig-pk-add-branch">+ OR 分支</button>
                        </div>
                        ${draftQuery.branches.length > 1 ? `
                            <div class="ig-branch-tabs">
                                ${draftQuery.branches.map((_, idx) => `
                                    <span class="ig-branch-tab ${idx === activeBranchIdx ? 'active' : ''}" data-pk-branch="${idx}">
                                        分支 ${idx + 1}
                                        <i class="fa-solid fa-xmark ig-branch-del" data-pk-del-branch="${idx}" title="删除分支"></i>
                                    </span>
                                `).join('')}
                            </div>
                        ` : ''}

                        <div class="ig-subblock">
                            <div class="ig-sub-title">图库</div>
                            <div class="ig-chip-box">
                                ${libs.map((l) => {
                                    const active = (br.libraryIds || []).includes(l.id);
                                    return `<button type="button" class="ig-chip ${active ? 'ig-st-any' : ''}" data-pk-lib="${esc(l.id)}">${esc(l.name)}</button>`;
                                }).join('') || '<span class="ig-muted">未加载</span>'}
                            </div>
                        </div>

                        <div class="ig-subblock">
                            <div class="ig-row-between">
                                <span class="ig-sub-title">标签（<b class="c-any">OR</b>/<b class="c-all">AND</b>/<b class="c-none">NOT</b>）</span>
                                <span class="ig-muted">已选 ${(br.tagsAny.length + br.tagsAll.length + br.tagsNone.length)}</span>
                            </div>
                            <input type="text" id="ig-pk-tag-search" value="${esc(tagSearch)}" placeholder="过滤标签..." />
                            ${sameSuffixMatches.length > 1 ? `
                                <div class="ig-batch-bar">
                                    <span>同名「${esc(tagSearch.trim())}」(${sameSuffixMatches.length})：</span>
                                    <button type="button" class="ig-btn ig-btn-xs" data-pk-batch-tag="any">全OR</button>
                                    <button type="button" class="ig-btn ig-btn-xs" data-pk-batch-tag="none">全NOT</button>
                                    <button type="button" class="ig-btn ig-btn-xs" data-pk-batch-tag="off">清</button>
                                </div>
                            ` : ''}
                            <div class="ig-chip-box ig-chip-scroll">
                                ${filteredTags.slice(0, 140).map((t) => {
                                    const st = getTriState(br, 'tagsAny', 'tagsAll', 'tagsNone', t.id);
                                    return `<button type="button" class="ig-chip ig-st-${st}" data-pk-tag="${esc(t.id)}">${esc(t.value)}</button>`;
                                }).join('') || '<span class="ig-muted">无匹配标签</span>'}
                            </div>
                        </div>

                        <div class="ig-subblock">
                            <div class="ig-row-between">
                                <span class="ig-sub-title">相册</span>
                                <span class="ig-muted">已选 ${(br.albumsAny.length + br.albumsAll.length + br.albumsNone.length)}</span>
                            </div>
                            <input type="text" id="ig-pk-album-search" value="${esc(albumSearch)}" placeholder="过滤相册..." />
                            <div class="ig-chip-box ig-chip-scroll">
                                ${filteredAlbums.map((a) => {
                                    const st = getTriState(br, 'albumsAny', 'albumsAll', 'albumsNone', a.id);
                                    return `<button type="button" class="ig-chip ig-st-${st}" data-pk-album="${esc(a.id)}">${esc(a.albumName)} (${a.assetCount})</button>`;
                                }).join('') || '<span class="ig-muted">无匹配相册</span>'}
                            </div>
                        </div>

                        <div class="ig-subblock">
                            <div class="ig-row-between">
                                <span class="ig-sub-title">人物</span>
                                <span class="ig-muted">已选 ${(br.peopleAny.length + br.peopleAll.length + br.peopleNone.length)}</span>
                            </div>
                            <input type="text" id="ig-pk-people-search" value="${esc(peopleSearch)}" placeholder="过滤人物..." />
                            <div class="ig-chip-box ig-chip-scroll">
                                ${filteredPeople.slice(0, 80).map((p) => {
                                    const st = getTriState(br, 'peopleAny', 'peopleAll', 'peopleNone', p.id);
                                    return `<button type="button" class="ig-chip ig-st-${st}" data-pk-person="${esc(p.id)}">${esc(p.name)}</button>`;
                                }).join('') || '<span class="ig-muted">无命名人物</span>'}
                            </div>
                        </div>

                        <div class="ig-subblock ig-grid-2">
                            <div class="ig-field">
                                <label>媒体类型</label>
                                <select id="ig-pk-type">
                                    <option value="ALL" ${br.mediaType === 'ALL' ? 'selected' : ''}>全部</option>
                                    <option value="IMAGE" ${br.mediaType === 'IMAGE' ? 'selected' : ''}>仅图片</option>
                                    <option value="VIDEO" ${br.mediaType === 'VIDEO' ? 'selected' : ''}>仅视频</option>
                                    <option value="LIVE" ${br.mediaType === 'LIVE' ? 'selected' : ''}>仅实况</option>
                                </select>
                            </div>
                            <div class="ig-field">
                                <label>收藏</label>
                                <select id="ig-pk-fav">
                                    <option value="" ${br.isFavorite === null ? 'selected' : ''}>不限</option>
                                    <option value="true" ${br.isFavorite === true ? 'selected' : ''}>仅收藏 ❤️</option>
                                    <option value="false" ${br.isFavorite === false ? 'selected' : ''}>排除收藏</option>
                                </select>
                            </div>
                            <div class="ig-field">
                                <label>最低星级</label>
                                <input type="number" id="ig-pk-minr" min="1" max="5" value="${br.minRating ?? ''}" placeholder="不限" />
                            </div>
                            <div class="ig-field">
                                <label>简介包含</label>
                                <input type="text" id="ig-pk-desclike" value="${esc(br.descriptionLike || '')}" placeholder="关键词..." />
                            </div>
                        </div>
                    </div>
                </div>

                <div class="ig-col-right">
                    <div class="ig-row-between ig-preview-head">
                        <span class="ig-sec-title">候选图片（点击即替换）<span id="ig-picker-count" class="ig-muted"></span></span>
                        <button type="button" class="ig-btn ig-btn-primary ig-btn-sm" id="ig-pk-go"><i class="fa-solid fa-magnifying-glass"></i> 刷新列表</button>
                    </div>
                    <div class="ig-preview-scroll">
                        <div class="ig-preview-grid ig-picker-grid" id="ig-picker-grid"></div>
                    </div>
                    <div class="ig-preview-foot" id="ig-picker-foot"></div>
                </div>
            </div>
        `;

        const triggerSearch = () => runSearch({ append: false });
        body.querySelector('#ig-pk-go-top')?.addEventListener('click', triggerSearch);
        body.querySelector('#ig-pk-go')?.addEventListener('click', triggerSearch);

        body.querySelector('#ig-pk-load-preset')?.addEventListener('click', () => {
            const id = body.querySelector('#ig-pk-preset')?.value;
            const found = presets2284.find((p) => p.id === id);
            if (!found || !found.query) return;
            draftQuery = mergeWithDefaults({ query: found.query }).query;
            activeBranchIdx = 0;
            notify('ok', `已载入 2284 预设「${found.name}」`);
            renderBody();
            triggerSearch();
        });

        body.querySelectorAll('[data-pk-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
                updateDraft((nq) => { nq.mode = btn.dataset.pkMode; });
                if (btn.dataset.pkMode !== 'smart' || (draftQuery.smartQuery || '').trim()) {
                    triggerSearch();
                }
            });
        });

        const smartInp = body.querySelector('#ig-pk-smart');
        smartInp?.addEventListener('input', (e) => {
            updateDraft((nq) => { nq.smartQuery = e.target.value; }, { rerender: false });
        });
        smartInp?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                triggerSearch();
            }
        });

        body.querySelector('#ig-pk-order-field')?.addEventListener('change', (e) => {
            updateDraft((nq) => { nq.orderField = e.target.value; }, { rerender: false });
            triggerSearch();
        });
        body.querySelector('#ig-pk-order-dir')?.addEventListener('change', (e) => {
            updateDraft((nq) => { nq.orderDirection = e.target.value; }, { rerender: false });
            triggerSearch();
        });

        body.querySelector('#ig-pk-add-branch')?.addEventListener('click', () => {
            updateDraft((nq) => {
                nq.branches.push(createEmptyBranch());
                activeBranchIdx = nq.branches.length - 1;
            });
        });
        body.querySelectorAll('[data-pk-branch]').forEach((el) => {
            el.addEventListener('click', (e) => {
                if (e.target.closest('[data-pk-del-branch]')) return;
                activeBranchIdx = Number(el.dataset.pkBranch) || 0;
                renderBody();
            });
        });
        body.querySelectorAll('[data-pk-del-branch]').forEach((el) => {
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                const idx = Number(el.dataset.pkDelBranch);
                updateDraft((nq) => {
                    if (nq.branches.length > 1) {
                        nq.branches.splice(idx, 1);
                        activeBranchIdx = Math.min(activeBranchIdx, nq.branches.length - 1);
                    }
                });
            });
        });

        body.querySelectorAll('[data-pk-lib]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const lid = btn.dataset.pkLib;
                updateDraft((nq) => {
                    const b = nq.branches[activeBranchIdx];
                    b.libraryIds = b.libraryIds.includes(lid)
                        ? b.libraryIds.filter((x) => x !== lid)
                        : [...b.libraryIds, lid];
                });
            });
        });

        body.querySelector('#ig-pk-tag-search')?.addEventListener('input', (e) => {
            tagSearch = e.target.value;
            renderBody();
            const inp = body.querySelector('#ig-pk-tag-search');
            if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
        });
        body.querySelectorAll('[data-pk-batch-tag]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const targetState = btn.dataset.pkBatchTag;
                updateDraft((nq) => {
                    const b = nq.branches[activeBranchIdx];
                    for (const t of sameSuffixMatches) {
                        setTriState(b, 'tagsAny', 'tagsAll', 'tagsNone', t.id, targetState);
                    }
                });
            });
        });
        body.querySelectorAll('[data-pk-tag]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const tid = btn.dataset.pkTag;
                updateDraft((nq) => {
                    const b = nq.branches[activeBranchIdx];
                    const cur = getTriState(b, 'tagsAny', 'tagsAll', 'tagsNone', tid);
                    setTriState(b, 'tagsAny', 'tagsAll', 'tagsNone', tid, cycleTriState(cur));
                });
            });
        });

        body.querySelector('#ig-pk-album-search')?.addEventListener('input', (e) => {
            albumSearch = e.target.value;
            renderBody();
            const inp = body.querySelector('#ig-pk-album-search');
            if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
        });
        body.querySelectorAll('[data-pk-album]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const aid = btn.dataset.pkAlbum;
                updateDraft((nq) => {
                    const b = nq.branches[activeBranchIdx];
                    const cur = getTriState(b, 'albumsAny', 'albumsAll', 'albumsNone', aid);
                    setTriState(b, 'albumsAny', 'albumsAll', 'albumsNone', aid, cycleTriState(cur));
                });
            });
        });

        body.querySelector('#ig-pk-people-search')?.addEventListener('input', (e) => {
            peopleSearch = e.target.value;
            renderBody();
            const inp = body.querySelector('#ig-pk-people-search');
            if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
        });
        body.querySelectorAll('[data-pk-person]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const pid = btn.dataset.pkPerson;
                updateDraft((nq) => {
                    const b = nq.branches[activeBranchIdx];
                    const cur = getTriState(b, 'peopleAny', 'peopleAll', 'peopleNone', pid);
                    setTriState(b, 'peopleAny', 'peopleAll', 'peopleNone', pid, cycleTriState(cur));
                });
            });
        });

        body.querySelector('#ig-pk-type')?.addEventListener('change', (e) => {
            updateDraft((nq) => { nq.branches[activeBranchIdx].mediaType = e.target.value; }, { rerender: false });
        });
        body.querySelector('#ig-pk-fav')?.addEventListener('change', (e) => {
            updateDraft((nq) => {
                const v = e.target.value;
                nq.branches[activeBranchIdx].isFavorite = v === '' ? null : v === 'true';
            }, { rerender: false });
        });
        body.querySelector('#ig-pk-minr')?.addEventListener('change', (e) => {
            updateDraft((nq) => {
                const v = e.target.value;
                nq.branches[activeBranchIdx].minRating = v === '' ? null : Math.max(1, Math.min(5, Number(v)));
            }, { rerender: false });
        });
        const descInp = body.querySelector('#ig-pk-desclike');
        descInp?.addEventListener('input', (e) => {
            updateDraft((nq) => { nq.branches[activeBranchIdx].descriptionLike = e.target.value; }, { rerender: false });
        });
        descInp?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                triggerSearch();
            }
        });

        renderGrid();
    }

    function renderGrid() {
        if (!backdropEl || !openState) return;
        const grid = backdropEl.querySelector('#ig-picker-grid');
        const foot = backdropEl.querySelector('#ig-picker-foot');
        const cntEl = backdropEl.querySelector('#ig-picker-count');
        if (!grid) return;

        const serverUrl = getSettings().serverUrl;
        if (cntEl) {
            cntEl.textContent = totalCount !== null
                ? ` (${items.length} / ${totalCount})`
                : (items.length ? ` (${items.length})` : '');
        }

        if (loading && items.length === 0) {
            grid.innerHTML = `<div class="ig-empty"><i class="fa-solid fa-spinner fa-spin"></i> 正在检索 Immich...</div>`;
            if (foot) foot.innerHTML = '';
            return;
        }
        if (items.length === 0) {
            grid.innerHTML = `<div class="ig-empty">当前筛选条件下暂无结果，调整左侧条件或点「全库浏览」后再试。</div>`;
            if (foot) foot.innerHTML = '';
            return;
        }

        grid.innerHTML = items.map((it, idx) => {
            const thumb = resolveMediaUrl(serverUrl, it.thumbUrl || `/api/thumb/${it.id}`);
            const isCur = it.id === currentAssetId;
            return `
                <div class="ig-prev-card ${isCur ? 'ig-pinned' : ''}" data-pk-idx="${idx}" title="点击替换本轮配图">
                    <img src="${esc(thumb)}" loading="lazy" alt="${esc(it.originalFileName || '')}" />
                    ${it.type === 'VIDEO' ? '<span class="ig-badge ig-badge-video">VID</span>' : ''}
                    ${it.isMotion ? '<span class="ig-badge ig-badge-live">LIVE</span>' : ''}
                    ${isCur ? '<span class="ig-badge ig-badge-pin">当前</span>' : ''}
                    <div class="ig-prev-overlay ig-picker-overlay">
                        <button type="button" class="ig-btn ig-btn-primary ig-btn-xs" data-pk-choose="${idx}">
                            <i class="fa-solid fa-check"></i> 选用
                        </button>
                        <button type="button" class="ig-btn ig-btn-xs" data-pk-zoom="${idx}" title="查看大图">
                            <i class="fa-solid fa-magnifying-glass-plus"></i>
                        </button>
                    </div>
                </div>
            `;
        }).join('');

        const chooseItem = (idx) => {
            const it = items[idx];
            if (!it) return;
            const queryHint = draftQuery.mode === 'smart' ? (draftQuery.smartQuery || '').trim() : '';
            onSelectAsset(targetMesId, it, { effectiveQuery: queryHint });
            close();
        };

        grid.querySelectorAll('[data-pk-idx]').forEach((card) => {
            card.addEventListener('click', (e) => {
                if (e.target.closest('[data-pk-zoom]')) return;
                chooseItem(Number(card.dataset.pkIdx));
            });
        });
        grid.querySelectorAll('[data-pk-choose]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                chooseItem(Number(btn.dataset.pkChoose));
            });
        });
        grid.querySelectorAll('[data-pk-zoom]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const it = items[Number(btn.dataset.pkZoom)];
                if (it) onOpenLightbox({ matched: true, asset: it, effectiveQuery: draftQuery.smartQuery || '' });
            });
        });

        if (foot) {
            foot.innerHTML = nextCursor
                ? `<button type="button" class="ig-btn ig-btn-sm" id="ig-pk-more" ${loading ? 'disabled' : ''}>加载更多...</button>`
                : '';
            foot.querySelector('#ig-pk-more')?.addEventListener('click', () => runSearch({ append: true }));
        }
    }

    function open({ mesId, currentEntry = null } = {}) {
        const s = getSettings();
        targetMesId = mesId;
        currentAssetId = currentEntry?.asset?.id || '';
        draftQuery = deepClone(s.query);
        if (draftQuery.mode === 'smart' && currentEntry?.effectiveQuery) {
            draftQuery.smartQuery = currentEntry.effectiveQuery;
        }
        activeBranchIdx = 0;
        items = [];
        totalCount = null;
        nextCursor = null;

        const el = ensureBackdrop();
        el.classList.add('ig-open');
        openState = true;

        if (!onKeyHandler) {
            onKeyHandler = (e) => {
                if (e.key === 'Escape' && openState) {
                    // Don't close picker if lightbox is above it
                    if (document.querySelector('.ig-lightbox')) return;
                    close();
                }
            };
            document.addEventListener('keydown', onKeyHandler);
        }

        renderBody();
        loadMeta({ force: !metaCache });
        // Auto-load results immediately (if smart mode has empty query, fall back to metadata preview only if user hasn't typed)
        if (draftQuery.mode !== 'smart' || (draftQuery.smartQuery || '').trim()) {
            runSearch({ append: false });
        } else {
            notify('info', '当前为 AI 语义模式且搜索词为空：可输入语义词按回车，或切换到「标准元数据」/「全库浏览」直接选图');
        }
    }

    function close() {
        if (backdropEl) backdropEl.classList.remove('ig-open');
        openState = false;
    }

    function dispose() {
        if (onKeyHandler) {
            document.removeEventListener('keydown', onKeyHandler);
            onKeyHandler = null;
        }
        backdropEl?.remove();
        backdropEl = null;
        openState = false;
    }

    return {
        open,
        close,
        isOpen: () => openState,
        dispose,
    };
}
