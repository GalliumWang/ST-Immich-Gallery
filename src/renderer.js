import { resolveMediaUrl } from './api.js';

function escapeHtml(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatDateShort(iso) {
    if (!iso) return '';
    return String(iso).slice(0, 10);
}

export function getEntryForMessage(msg, settings) {
    const store = msg?.extra?.immich_gallery;
    if (!store) return null;
    if (settings.swipeBehavior === 'keep' && store.locked) {
        return store.locked;
    }
    const swipeId = Number.isInteger(msg.swipe_id) ? msg.swipe_id : 0;
    if (store.bySwipe && store.bySwipe[swipeId]) {
        return store.bySwipe[swipeId];
    }
    if (store.locked) return store.locked;
    if (store.latest) return store.latest;
    return null;
}

export function setEntryForMessage(msg, entry, settings) {
    if (!msg) return;
    if (!msg.extra || typeof msg.extra !== 'object') {
        msg.extra = {};
    }
    if (!msg.extra.immich_gallery || typeof msg.extra.immich_gallery !== 'object') {
        msg.extra.immich_gallery = { bySwipe: {} };
    }
    const store = msg.extra.immich_gallery;
    if (!store.bySwipe || typeof store.bySwipe !== 'object') {
        store.bySwipe = {};
    }
    const swipeId = Number.isInteger(msg.swipe_id) ? msg.swipe_id : 0;
    store.bySwipe[swipeId] = entry;
    store.latest = entry;
    if (settings.swipeBehavior === 'keep' || !store.locked) {
        store.locked = entry;
    }
}

export function clearEntryForMessage(msg) {
    if (!msg?.extra?.immich_gallery) return;
    const store = msg.extra.immich_gallery;
    const swipeId = Number.isInteger(msg.swipe_id) ? msg.swipe_id : 0;
    if (store.bySwipe) {
        delete store.bySwipe[swipeId];
    }
    delete store.locked;
    delete store.latest;
    if (!store.bySwipe || Object.keys(store.bySwipe).length === 0) {
        delete msg.extra.immich_gallery;
    }
}

export function createMediaRenderer({
    getSettings,
    onUpdateSettings,
    onRerollMessage,
    onManualPickMessage,
    onPinAsset,
    onDeleteMessageMedia,
    onOpenPanel,
}) {
    let videoObserver = null;
    let floatingEl = null;
    let lightboxEl = null;
    let currentFloatingEntry = null;
    let currentFloatingMesId = null;

    function ensureVideoObserver() {
        if (videoObserver || typeof IntersectionObserver !== 'function') return videoObserver;
        videoObserver = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                const vid = entry.target;
                if (!(vid instanceof HTMLVideoElement)) continue;
                if (vid.dataset.autoplay !== '1') continue;
                if (entry.isIntersecting) {
                    vid.play().catch(() => { /* autoplay policy */ });
                } else {
                    vid.pause();
                }
            }
        }, { threshold: 0.25 });
        return videoObserver;
    }

    function buildMediaInnerHtml(entry, settings, { isFloating = false } = {}) {
        const serverUrl = settings.serverUrl;
        if (entry.loading) {
            return `
                <div class="ig-loading-card">
                    <i class="fa-solid fa-spinner fa-spin"></i>
                    <span>${escapeHtml(entry.loadingText || '正在从 Immich 匹配图片...')}</span>
                </div>
            `;
        }

        if (!entry.matched || !entry.asset) {
            const fbUrl = resolveMediaUrl(serverUrl, entry.fallbackUrl || '/api/rp/fallback.svg');
            return `
                <div class="ig-media-wrap ig-fallback-wrap">
                    <img class="ig-media-img ig-fallback-img" src="${escapeHtml(fbUrl)}" alt="本轮未匹配到可选图片" loading="lazy" />
                </div>
            `;
        }

        const asset = entry.asset;
        const maxH = isFloating ? 460 : (Number(settings.bubbleMaxHeight) || 420);

        if (asset.type === 'VIDEO') {
            const vidUrl = resolveMediaUrl(serverUrl, asset.videoUrl || `/api/video/${asset.id}`);
            const posterUrl = resolveMediaUrl(serverUrl, asset.previewUrl || `/api/thumb/${asset.id}?size=preview`);
            const autoplay = settings.videoAutoplay !== false;
            return `
                <div class="ig-media-wrap ig-video-wrap">
                    <video class="ig-media-video"
                        src="${escapeHtml(vidUrl)}"
                        poster="${escapeHtml(posterUrl)}"
                        muted
                        loop
                        playsinline
                        controls
                        preload="metadata"
                        data-autoplay="${autoplay ? '1' : '0'}"
                        style="max-height:${maxH}px"
                    ></video>
                    <span class="ig-badge ig-badge-video"><i class="fa-solid fa-film"></i> VIDEO</span>
                </div>
            `;
        }

        const imgPath = settings.imageQuality === 'original'
            ? (asset.originalUrl || `/api/original/${asset.id}`)
            : (asset.previewUrl || `/api/thumb/${asset.id}?size=preview`);
        const imgUrl = resolveMediaUrl(serverUrl, imgPath);

        if (asset.isMotion && asset.livePhotoVideoId) {
            const liveUrl = resolveMediaUrl(serverUrl, asset.liveVideoUrl || `/api/video/${asset.livePhotoVideoId}`);
            return `
                <div class="ig-media-wrap ig-live-wrap" data-live-url="${escapeHtml(liveUrl)}">
                    <img class="ig-media-img" src="${escapeHtml(imgUrl)}" alt="${escapeHtml(asset.originalFileName || 'Immich Photo')}" loading="lazy" style="max-height:${maxH}px" />
                    <video class="ig-live-video" src="${escapeHtml(liveUrl)}" muted loop playsinline preload="none" style="max-height:${maxH}px"></video>
                    <span class="ig-badge ig-badge-live" title="悬停或点击播放实况动图"><i class="fa-solid fa-bullseye"></i> LIVE</span>
                </div>
            `;
        }

        return `
            <div class="ig-media-wrap">
                <img class="ig-media-img" src="${escapeHtml(imgUrl)}" alt="${escapeHtml(asset.originalFileName || 'Immich Photo')}" loading="lazy" style="max-height:${maxH}px" />
            </div>
        `;
    }

    function wireMediaInteractions(rootEl, entry, mesId) {
        const obs = ensureVideoObserver();
        rootEl.querySelectorAll('video.ig-media-video').forEach((v) => {
            if (obs) obs.observe(v);
        });

        const liveWrap = rootEl.querySelector('.ig-live-wrap');
        if (liveWrap) {
            const liveVid = liveWrap.querySelector('.ig-live-video');
            const startLive = () => {
                liveWrap.classList.add('ig-live-playing');
                if (liveVid) {
                    liveVid.currentTime = 0;
                    liveVid.play().catch(() => {});
                }
            };
            const stopLive = () => {
                liveWrap.classList.remove('ig-live-playing');
                if (liveVid) liveVid.pause();
            };
            liveWrap.addEventListener('mouseenter', startLive);
            liveWrap.addEventListener('mouseleave', stopLive);
            const badge = liveWrap.querySelector('.ig-badge-live');
            badge?.addEventListener('click', (e) => {
                e.stopPropagation();
                if (liveWrap.classList.contains('ig-live-playing')) stopLive();
                else startLive();
            });
        }

        const imgEl = rootEl.querySelector('.ig-media-img:not(.ig-fallback-img)');
        if (imgEl && entry.asset) {
            imgEl.style.cursor = 'zoom-in';
            imgEl.addEventListener('click', (e) => {
                e.stopPropagation();
                openLightbox(entry);
            });
        }

        rootEl.querySelector('[data-ig-action="zoom"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            if (entry.asset) openLightbox(entry);
        });
        rootEl.querySelector('[data-ig-action="manual-pick"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            if (typeof onManualPickMessage === 'function') {
                onManualPickMessage(mesId, entry);
            }
        });
        rootEl.querySelector('[data-ig-action="reroll"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            if (mesId !== null && mesId !== undefined) onRerollMessage(mesId, null);
        });
        rootEl.querySelector('[data-ig-action="edit-query"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            if (mesId === null || mesId === undefined) return;
            const currentQ = entry.effectiveQuery || '';
            const nextQ = window.prompt('输入本轮自定义语义搜索词重搜（留空取消）：', currentQ);
            if (nextQ && nextQ.trim()) {
                onRerollMessage(mesId, nextQ.trim());
            }
        });
        rootEl.querySelector('[data-ig-action="pin"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            if (entry.asset) onPinAsset(entry.asset);
        });
        rootEl.querySelector('[data-ig-action="remove"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            if (mesId !== null && mesId !== undefined) onDeleteMessageMedia(mesId);
        });
    }

    function buildToolbarHtml(entry) {
        if (entry.loading) return '';
        const q = (entry.effectiveQuery || '').trim();
        const titleHint = q
            ? `搜索词: ${q}`
            : (entry.strategy === 'manual'
                ? `手动选图${entry.asset ? ` · ${formatDateShort(entry.asset.localDateTime || entry.asset.fileCreatedAt)}` : ''}`
                : (entry.strategy === 'pinned'
                    ? '固定图片'
                    : (entry.asset ? formatDateShort(entry.asset.localDateTime || entry.asset.fileCreatedAt) : (entry.reason || '未命中'))));
        const hasAsset = Boolean(entry.matched && entry.asset);
        return `
            <div class="ig-card-bar">
                <span class="ig-card-meta" title="${escapeHtml(titleHint)}">${escapeHtml(titleHint)}</span>
                <div class="ig-card-actions">
                    ${hasAsset ? '<button type="button" class="ig-icon-btn" data-ig-action="zoom" title="放大预览 / 查看原帖"><i class="fa-solid fa-magnifying-glass-plus"></i></button>' : ''}
                    <button type="button" class="ig-icon-btn ig-icon-pick" data-ig-action="manual-pick" title="手动筛选更换本轮图片"><i class="fa-solid fa-images"></i></button>
                    <button type="button" class="ig-icon-btn" data-ig-action="reroll" title="换一张 (Reroll)"><i class="fa-solid fa-dice"></i></button>
                    <button type="button" class="ig-icon-btn" data-ig-action="edit-query" title="修改本轮搜图词重搜"><i class="fa-solid fa-wand-magic-sparkles"></i></button>
                    ${hasAsset ? '<button type="button" class="ig-icon-btn" data-ig-action="pin" title="设为固定图"><i class="fa-solid fa-thumbtack"></i></button>' : ''}
                    <button type="button" class="ig-icon-btn ig-icon-danger" data-ig-action="remove" title="移除本轮配图"><i class="fa-solid fa-xmark"></i></button>
                </div>
            </div>
        `;
    }

    function renderBubbleMedia(mesId, entry) {
        const mesEl = document.querySelector(`#chat .mes[mesid="${mesId}"]`);
        if (!mesEl) return;
        const existing = mesEl.querySelector('.ig-bubble-container');
        if (!entry) {
            existing?.remove();
            return;
        }
        const settings = getSettings();
        if (settings.displayMode !== 'bubble') {
            existing?.remove();
            return;
        }

        const mesText = mesEl.querySelector('.mes_text') || mesEl.querySelector('.mes_block');
        if (!mesText) return;

        let container = existing;
        if (!container) {
            container = document.createElement('div');
            container.className = 'ig-bubble-container';
        }
        container.innerHTML = `
            <div class="ig-card">
                ${buildMediaInnerHtml(entry, settings, { isFloating: false })}
                ${buildToolbarHtml(entry)}
            </div>
        `;

        container.classList.toggle('ig-bubble-top', settings.bubblePosition === 'top');
        container.classList.toggle('ig-bubble-bottom', settings.bubblePosition !== 'top');
        if (settings.bubblePosition === 'top') {
            if (mesText.previousElementSibling !== container) {
                mesText.before(container);
            }
        } else {
            if (mesText.nextElementSibling !== container) {
                mesText.after(container);
            }
        }

        wireMediaInteractions(container, entry, mesId);
    }

    function clearAllBubbles() {
        document.querySelectorAll('#chat .ig-bubble-container').forEach((el) => el.remove());
    }

    function ensureFloatingFrame() {
        if (floatingEl && document.body.contains(floatingEl)) return floatingEl;
        const settings = getSettings();
        const pos = settings.floatingPos || { right: 20, bottom: 84, width: 320, collapsed: false };

        const el = document.createElement('div');
        el.id = 'ig-floating-frame';
        el.className = 'ig-floating-frame';
        el.style.right = `${pos.right ?? 20}px`;
        el.style.bottom = `${pos.bottom ?? 84}px`;
        el.style.width = `${pos.width ?? 320}px`;
        if (pos.collapsed) el.classList.add('ig-collapsed');

        el.innerHTML = `
            <div class="ig-floating-header" title="拖动调整位置">
                <span class="ig-floating-title"><i class="fa-solid fa-images"></i> Immich 配图</span>
                <div class="ig-floating-hbtns">
                    <button type="button" class="ig-icon-btn" data-ig-float="settings" title="打开图库设置"><i class="fa-solid fa-sliders"></i></button>
                    <button type="button" class="ig-icon-btn" data-ig-float="collapse" title="折叠/展开"><i class="fa-solid fa-chevron-down"></i></button>
                </div>
            </div>
            <div class="ig-floating-body">
                <div class="ig-floating-empty">暂无配图（开启自动配图并在 RP 对话后自动显示）</div>
            </div>
        `;

        const header = el.querySelector('.ig-floating-header');
        let dragging = false;
        let startX = 0;
        let startY = 0;
        let startRight = 20;
        let startBottom = 84;

        header.addEventListener('pointerdown', (e) => {
            if (e.target.closest('button')) return;
            dragging = true;
            startX = e.clientX;
            startY = e.clientY;
            startRight = parseFloat(el.style.right) || 20;
            startBottom = parseFloat(el.style.bottom) || 84;
            header.setPointerCapture(e.pointerId);
        });
        header.addEventListener('pointermove', (e) => {
            if (!dragging) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            const nextRight = Math.max(8, Math.min(window.innerWidth - 120, startRight - dx));
            const nextBottom = Math.max(8, Math.min(window.innerHeight - 60, startBottom - dy));
            el.style.right = `${Math.round(nextRight)}px`;
            el.style.bottom = `${Math.round(nextBottom)}px`;
        });
        header.addEventListener('pointerup', (e) => {
            if (!dragging) return;
            dragging = false;
            try { header.releasePointerCapture(e.pointerId); } catch {}
            const s = getSettings();
            onUpdateSettings({
                floatingPos: {
                    ...(s.floatingPos || {}),
                    right: parseInt(el.style.right, 10) || 20,
                    bottom: parseInt(el.style.bottom, 10) || 84,
                },
            });
        });

        el.querySelector('[data-ig-float="settings"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            onOpenPanel();
        });
        el.querySelector('[data-ig-float="collapse"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const collapsed = el.classList.toggle('ig-collapsed');
            const s = getSettings();
            onUpdateSettings({ floatingPos: { ...(s.floatingPos || {}), collapsed } });
        });

        document.body.appendChild(el);
        floatingEl = el;
        return el;
    }

    function renderFloatingMedia(mesId, entry) {
        const settings = getSettings();
        if (settings.displayMode !== 'floating') {
            floatingEl?.remove();
            floatingEl = null;
            return;
        }
        currentFloatingMesId = mesId;
        currentFloatingEntry = entry;
        const el = ensureFloatingFrame();
        const body = el.querySelector('.ig-floating-body');
        if (!body) return;
        if (!entry) {
            body.innerHTML = `<div class="ig-floating-empty">暂无配图（开启自动配图并在 RP 对话后自动显示）</div>`;
            return;
        }
        body.innerHTML = `
            <div class="ig-card ig-card-floating">
                ${buildMediaInnerHtml(entry, settings, { isFloating: true })}
                ${buildToolbarHtml(entry)}
            </div>
        `;
        wireMediaInteractions(body, entry, mesId);
    }

    function openLightbox(entry) {
        const asset = entry?.asset;
        if (!asset) return;
        const settings = getSettings();
        const serverUrl = settings.serverUrl;

        closeLightbox();
        const overlay = document.createElement('div');
        overlay.className = 'ig-lightbox';

        let mediaHtml = '';
        if (asset.type === 'VIDEO') {
            const vidUrl = resolveMediaUrl(serverUrl, asset.videoUrl || `/api/video/${asset.id}`);
            mediaHtml = `<video class="ig-lb-media" src="${escapeHtml(vidUrl)}" controls autoplay loop playsinline></video>`;
        } else {
            const origUrl = resolveMediaUrl(serverUrl, asset.originalUrl || `/api/original/${asset.id}`);
            const prevUrl = resolveMediaUrl(serverUrl, asset.previewUrl || `/api/thumb/${asset.id}?size=preview`);
            mediaHtml = `<img class="ig-lb-media" src="${escapeHtml(origUrl)}" onerror="this.src='${escapeHtml(prevUrl)}'" alt="${escapeHtml(asset.originalFileName || '')}" />`;
        }

        const desc = (asset.description || '').trim();
        const queryUsed = (entry.effectiveQuery || '').trim();
        const dt = formatDateShort(asset.localDateTime || asset.fileCreatedAt);

        overlay.innerHTML = `
            <div class="ig-lb-inner">
                <button type="button" class="ig-lb-close" title="关闭"><i class="fa-solid fa-xmark"></i></button>
                <div class="ig-lb-stage">${mediaHtml}</div>
                <div class="ig-lb-info">
                    <div class="ig-lb-meta">
                        <span>${escapeHtml(asset.originalFileName || asset.id)}</span>
                        ${dt ? `<span>· ${escapeHtml(dt)}</span>` : ''}
                        ${asset.width && asset.height ? `<span>· ${asset.width}×${asset.height}</span>` : ''}
                        ${asset.webUrl ? `<a href="${escapeHtml(asset.webUrl)}" target="_blank" rel="noopener">在 Immich 中打开 ↗</a>` : ''}
                        ${asset.isMotion && asset.livePhotoVideoId ? `<button type="button" class="ig-btn ig-btn-sm" data-ig-lb="toggle-live"><i class="fa-solid fa-bullseye"></i> 播放实况视频</button>` : ''}
                        <button type="button" class="ig-btn ig-btn-sm" data-ig-lb="pin"><i class="fa-solid fa-thumbtack"></i> 设为固定图</button>
                    </div>
                    ${queryUsed ? `<div class="ig-lb-query"><b>本轮搜索词：</b>${escapeHtml(queryUsed)}</div>` : ''}
                    ${desc ? `<div class="ig-lb-desc">${escapeHtml(desc)}</div>` : ''}
                </div>
            </div>
        `;

        overlay.addEventListener('click', (e) => {
            if (e.target === overlay || e.target.closest('.ig-lb-close')) {
                closeLightbox();
            }
        });
        overlay.querySelector('[data-ig-lb="pin"]')?.addEventListener('click', () => {
            onPinAsset(asset);
            closeLightbox();
        });
        overlay.querySelector('[data-ig-lb="toggle-live"]')?.addEventListener('click', (e) => {
            const btn = e.currentTarget;
            const stage = overlay.querySelector('.ig-lb-stage');
            if (!stage) return;
            if (stage.dataset.showingLive === '1') {
                const origUrl = resolveMediaUrl(serverUrl, asset.originalUrl || `/api/original/${asset.id}`);
                stage.innerHTML = `<img class="ig-lb-media" src="${escapeHtml(origUrl)}" alt="" />`;
                stage.dataset.showingLive = '0';
                btn.innerHTML = '<i class="fa-solid fa-bullseye"></i> 播放实况视频';
            } else {
                const liveUrl = resolveMediaUrl(serverUrl, asset.liveVideoUrl || `/api/video/${asset.livePhotoVideoId}`);
                stage.innerHTML = `<video class="ig-lb-media" src="${escapeHtml(liveUrl)}" controls autoplay loop playsinline></video>`;
                stage.dataset.showingLive = '1';
                btn.innerHTML = '<i class="fa-solid fa-image"></i> 切回静图';
            }
        });

        const onKey = (e) => {
            if (e.key === 'Escape') closeLightbox();
        };
        document.addEventListener('keydown', onKey);
        overlay._cleanupKey = onKey;

        document.body.appendChild(overlay);
        lightboxEl = overlay;
    }

    function closeLightbox() {
        if (!lightboxEl) return;
        if (lightboxEl._cleanupKey) {
            document.removeEventListener('keydown', lightboxEl._cleanupKey);
        }
        lightboxEl.remove();
        lightboxEl = null;
    }

    function renderChatAll(chat) {
        const settings = getSettings();
        if (settings.displayMode === 'bubble') {
            floatingEl?.remove();
            floatingEl = null;
            if (!Array.isArray(chat)) return;
            for (let i = 0; i < chat.length; i++) {
                const entry = getEntryForMessage(chat[i], settings);
                if (entry) {
                    renderBubbleMedia(i, entry);
                } else {
                    const mesEl = document.querySelector(`#chat .mes[mesid="${i}"]`);
                    mesEl?.querySelector('.ig-bubble-container')?.remove();
                }
            }
        } else {
            clearAllBubbles();
            let latestMesId = null;
            let latestEntry = null;
            if (Array.isArray(chat)) {
                for (let i = chat.length - 1; i >= 0; i--) {
                    const entry = getEntryForMessage(chat[i], settings);
                    if (entry) {
                        latestMesId = i;
                        latestEntry = entry;
                        break;
                    }
                }
            }
            renderFloatingMedia(latestMesId, latestEntry);
        }
    }

    function renderOne(mesId, entry) {
        const settings = getSettings();
        if (settings.displayMode === 'floating') {
            renderFloatingMedia(mesId, entry);
        } else {
            renderBubbleMedia(mesId, entry);
        }
    }

    function dispose() {
        closeLightbox();
        clearAllBubbles();
        floatingEl?.remove();
        floatingEl = null;
        if (videoObserver) {
            videoObserver.disconnect();
            videoObserver = null;
        }
    }

    return {
        renderOne,
        renderChatAll,
        openLightbox,
        closeLightbox,
        dispose,
        getCurrentFloating: () => ({ mesId: currentFloatingMesId, entry: currentFloatingEntry }),
    };
}
