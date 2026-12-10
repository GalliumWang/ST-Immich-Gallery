// ST-Immich-Gallery — TauriTavern / SillyTavern RP Gallery Extension
// Connects to local Immich Advanced Search backend (port 2284) + local Splash (qwen4-35b-a3b).

import {
    EXTENSION_NAME,
    SETTINGS_KEY,
    VERSION,
    deepClone,
    mergeWithDefaults,
} from './src/defaults.js';
import { createImmichGalleryApi } from './src/api.js';
import {
    clearEntryForMessage,
    createMediaRenderer,
    getEntryForMessage,
    setEntryForMessage,
} from './src/renderer.js';
import { createGalleryPanel } from './src/panel.js';
import { createAssetPickerModal } from './src/picker.js';

let runtime = null;
let hookTriggered = false;

function getCtx() {
    return globalThis.SillyTavern?.getContext?.() || null;
}

function loadSettings() {
    const ctx = getCtx();
    const saved = ctx?.extensionSettings?.[SETTINGS_KEY];
    const merged = mergeWithDefaults(saved);
    if (ctx?.extensionSettings) {
        ctx.extensionSettings[SETTINGS_KEY] = merged;
    }
    return merged;
}

function saveSettings(next) {
    const ctx = getCtx();
    if (ctx?.extensionSettings) {
        ctx.extensionSettings[SETTINGS_KEY] = next;
    }
    try {
        ctx?.saveSettingsDebounced?.();
    } catch (err) {
        console.warn(`[${EXTENSION_NAME}] saveSettingsDebounced error:`, err);
    }
}

function hideExtensionsMenu() {
    const menu = document.getElementById('extensionsMenu');
    if (menu && menu.style && menu.style.display && menu.style.display !== 'none') {
        menu.style.display = 'none';
    }
}

function syncMenuVisuals(settings, isOpen) {
    const item = document.getElementById('ig-ext-menu-item');
    const dot = document.getElementById('ig-menu-dot');
    if (item) {
        item.classList.toggle('ig-menu-open', Boolean(isOpen));
        item.title = `Immich 图库（${settings.enabled ? '已开启' : '已关闭'} · 点击打开，右键快捷开关）`;
    }
    if (dot) {
        dot.classList.toggle('ig-dot-on', Boolean(settings.enabled));
    }
    const extToggle = document.getElementById('ig-ext-setting-enabled');
    if (extToggle) extToggle.checked = Boolean(settings.enabled);
}

function mountExtensionsMenuItem({ getSettings, onTogglePanel, onQuickToggleEnabled }) {
    if (typeof document === 'undefined') return true;
    const settings = getSettings();
    // Clean up any legacy topbar icon from earlier versions
    document.getElementById('ig-topbar-btn')?.remove();

    const existing = document.getElementById('ig-ext-menu-item');
    if (existing) {
        syncMenuVisuals(settings, false);
        return true;
    }

    const menu = document.getElementById('extensionsMenu');
    if (!menu) return false;

    const item = document.createElement('div');
    item.id = 'ig-ext-menu-item';
    item.className = 'list-group-item flex-container flexGap5';
    item.tabIndex = 0;
    item.setAttribute('role', 'button');

    const icon = document.createElement('i');
    icon.className = 'fa-solid fa-images';
    icon.setAttribute('aria-hidden', 'true');

    const label = document.createElement('span');
    label.textContent = 'Immich 图库';

    const dot = document.createElement('span');
    dot.id = 'ig-menu-dot';
    dot.className = 'ig-menu-dot';
    dot.setAttribute('aria-hidden', 'true');

    item.append(icon, label, dot);

    item.addEventListener('click', () => {
        hideExtensionsMenu();
        onTogglePanel();
    });
    item.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            hideExtensionsMenu();
            onTogglePanel();
        }
    });
    item.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        onQuickToggleEnabled();
    });

    menu.append(item);
    syncMenuVisuals(settings, false);
    return true;
}

function mountExtensionSettings({ getSettings, onUpdateSettings, onOpenPanel }) {
    if (typeof document === 'undefined') return true;
    if (document.getElementById('ig-ext-settings')) return true;

    const container = document.getElementById('extensions_settings2')
        || document.getElementById('extensions_settings');
    if (!container) return false;

    const s = getSettings();
    const wrapper = document.createElement('div');
    wrapper.id = 'ig-ext-settings';
    wrapper.className = 'extension_container ig-ext-card';
    wrapper.innerHTML = `
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Immich 图库 · RP Gallery</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content ig-ext-body">
                <label class="checkbox_label" for="ig-ext-setting-enabled">
                    <input type="checkbox" id="ig-ext-setting-enabled" ${s.enabled ? 'checked' : ''} />
                    <span>开启 RP 每轮自动配图</span>
                </label>
                <div class="ig-row ig-mt-sm">
                    <button type="button" id="ig-ext-open-btn" class="menu_button menu_button_icon">
                        <i class="fa-solid fa-images"></i>
                        <span>打开图库筛选与设置面板</span>
                    </button>
                </div>
                <div class="ig-muted ig-mt-sm">
                    对接 2284 强化搜索后端与本地 Splash (qwen4-35b-a3b)，支持三态标签、AI 动态正文语义搜、第 1 张 / 前 N 随机 / 固定图与双展示模式。
                </div>
            </div>
        </div>
    `;

    wrapper.querySelector('#ig-ext-setting-enabled')?.addEventListener('change', (e) => {
        onUpdateSettings({ enabled: e.target.checked });
    });
    wrapper.querySelector('#ig-ext-open-btn')?.addEventListener('click', (e) => {
        e.preventDefault();
        onOpenPanel();
    });

    container.appendChild(wrapper);
    return true;
}

function startRuntime() {
    if (runtime) return runtime;

    let settings = loadSettings();
    const inFlightMessages = new Set();

    const getSettings = () => settings;
    const api = createImmichGalleryApi(() => settings.serverUrl);

    let panel = null;
    let picker = null;
    let renderer = null;

    function updateSettings(patch) {
        const prevDisplayMode = settings.displayMode;
        const prevBubblePos = settings.bubblePosition;
        const prevSwipe = settings.swipeBehavior;
        const prevQual = settings.imageQuality;
        const prevAutoplay = settings.videoAutoplay;
        const prevMaxH = settings.bubbleMaxHeight;

        settings = mergeWithDefaults({ ...settings, ...patch });
        saveSettings(settings);
        syncMenuVisuals(settings, panel?.isOpen?.() || false);
        mountExtensionsMenuItem({
            getSettings,
            onTogglePanel: () => panel?.toggle(),
            onQuickToggleEnabled: () => updateSettings({ enabled: !settings.enabled }),
        });

        if (
            prevDisplayMode !== settings.displayMode
            || prevBubblePos !== settings.bubblePosition
            || prevSwipe !== settings.swipeBehavior
            || prevQual !== settings.imageQuality
            || prevAutoplay !== settings.videoAutoplay
            || prevMaxH !== settings.bubbleMaxHeight
        ) {
            const ctx = getCtx();
            renderer?.renderChatAll(ctx?.chat || []);
        }
    }

    function recordRecentAsset(assetId) {
        if (!assetId) return;
        const limit = Math.max(0, Number(settings.avoidRepeatCount) || 0);
        if (limit === 0) return;
        const next = [assetId, ...(settings.recentAssetIds || []).filter((x) => x !== assetId)].slice(0, limit);
        settings = { ...settings, recentAssetIds: next };
        saveSettings(settings);
    }

    async function pickAndAttachForMessage(mesId, { overrideQuery = null, force = false } = {}) {
        const ctx = getCtx();
        const chat = ctx?.chat;
        if (!Array.isArray(chat) || mesId < 0 || mesId >= chat.length) return;
        const msg = chat[mesId];
        if (!msg || msg.is_user || msg.is_system) return;

        if (!force && !settings.enabled) return;

        const key = `${mesId}:${msg.swipe_id ?? 0}`;
        if (inFlightMessages.has(key)) return;
        inFlightMessages.add(key);

        const loadingText = (settings.query.mode === 'smart' && settings.smartDynamic.enabled && settings.pickStrategy !== 'pinned' && !overrideQuery)
            ? '正在提炼本轮画面关键词并检索 Immich...'
            : '正在从 Immich 匹配图片...';
        renderer.renderOne(mesId, { loading: true, loadingText });

        try {
            const payload = {
                query: deepClone(settings.query),
                pickStrategy: settings.pickStrategy,
                randomTopN: settings.randomTopN,
                pinnedAssetId: settings.pinnedAsset?.id || null,
                excludeIds: settings.avoidRepeatCount > 0 ? (settings.recentAssetIds || []).slice(0, settings.avoidRepeatCount) : [],
                smartDynamic: {
                    ...deepClone(settings.smartDynamic),
                    rawText: String(msg.mes || ''),
                    overrideQuery: overrideQuery || null,
                },
            };

            if (overrideQuery) {
                payload.query.mode = 'smart';
                payload.smartDynamic.enabled = true;
                if (payload.pickStrategy === 'pinned') {
                    payload.pickStrategy = 'first';
                }
            }

            const resp = await api.rpPick(payload);
            const entry = {
                matched: Boolean(resp?.matched),
                strategy: resp?.strategy || payload.pickStrategy,
                asset: resp?.asset || null,
                fallbackUrl: resp?.fallbackUrl || '/api/rp/fallback.svg',
                reason: resp?.reason || '',
                effectiveQuery: resp?.effectiveQuery || '',
                dynamicKeywords: resp?.dynamicKeywords || '',
                pickedAt: Date.now(),
            };

            if (entry.matched && entry.asset?.id) {
                recordRecentAsset(entry.asset.id);
            }

            setEntryForMessage(msg, entry, settings);
            renderer.renderOne(mesId, entry);
            try {
                await ctx?.saveChat?.();
            } catch (saveErr) {
                console.warn(`[${EXTENSION_NAME}] saveChat failed:`, saveErr);
            }
        } catch (err) {
            console.error(`[${EXTENSION_NAME}] rpPick error:`, err);
            const errEntry = {
                matched: false,
                asset: null,
                fallbackUrl: `/api/rp/fallback.svg?title=${encodeURIComponent('配图请求失败')}&subtitle=${encodeURIComponent(String(err.message || err).slice(0, 68))}`,
                reason: String(err.message || err),
                effectiveQuery: '',
                pickedAt: Date.now(),
            };
            renderer.renderOne(mesId, errEntry);
        } finally {
            inFlightMessages.delete(key);
        }
    }

    async function replaceMessageAsset(mesId, asset, meta = {}) {
        const ctx = getCtx();
        const chat = ctx?.chat;
        if (!Array.isArray(chat) || !asset) return;
        let targetId = Number.isInteger(mesId) ? mesId : -1;
        if (targetId < 0 || targetId >= chat.length) {
            for (let i = chat.length - 1; i >= 0; i--) {
                if (chat[i] && !chat[i].is_user && !chat[i].is_system) {
                    targetId = i;
                    break;
                }
            }
        }
        if (targetId < 0 || !chat[targetId]) return;

        const msg = chat[targetId];
        const entry = {
            matched: true,
            strategy: 'manual',
            asset: deepClone(asset),
            fallbackUrl: '/api/rp/fallback.svg',
            reason: '',
            effectiveQuery: meta?.effectiveQuery || '',
            dynamicKeywords: '',
            pickedAt: Date.now(),
        };
        setEntryForMessage(msg, entry, settings);
        renderer.renderOne(targetId, entry);
        try {
            await ctx?.saveChat?.();
        } catch (saveErr) {
            console.warn(`[${EXTENSION_NAME}] saveChat failed:`, saveErr);
        }
        try {
            globalThis.toastr?.success?.(`已更换本轮配图：${asset.originalFileName || asset.id}`, 'Immich 图库');
        } catch {}
    }

    renderer = createMediaRenderer({
        getSettings,
        onUpdateSettings: updateSettings,
        onRerollMessage: (mesId, overrideQuery) => pickAndAttachForMessage(mesId, { overrideQuery, force: true }),
        onManualPickMessage: (mesId, currentEntry) => picker?.open({ mesId, currentEntry }),
        onPinAsset: (asset) => {
            updateSettings({ pinnedAsset: deepClone(asset), pickStrategy: 'pinned' });
            panel?.refresh();
            try {
                globalThis.toastr?.success?.(`已固定图片：${asset.originalFileName || asset.id}`, 'Immich 图库');
            } catch {}
        },
        onDeleteMessageMedia: async (mesId) => {
            const ctx = getCtx();
            const msg = ctx?.chat?.[mesId];
            if (msg) {
                clearEntryForMessage(msg);
                renderer.renderOne(mesId, null);
                if (settings.displayMode === 'floating') {
                    renderer.renderChatAll(ctx.chat);
                }
                try { await ctx?.saveChat?.(); } catch {}
            }
        },
        onOpenPanel: () => panel?.open(),
    });

    picker = createAssetPickerModal({
        api,
        getSettings,
        onSelectAsset: (mesId, asset, meta) => replaceMessageAsset(mesId, asset, meta),
        onOpenLightbox: (entry) => renderer.openLightbox(entry),
    });

    panel = createGalleryPanel({
        api,
        getSettings,
        onUpdateSettings: updateSettings,
        onApplyProfile: (name, config) => {
            updateSettings({ ...config, activeProfileName: name });
        },
        onTriggerLatestMessage: async () => {
            const ctx = getCtx();
            const chat = ctx?.chat || [];
            for (let i = chat.length - 1; i >= 0; i--) {
                if (chat[i] && !chat[i].is_user && !chat[i].is_system) {
                    await pickAndAttachForMessage(i, { force: true });
                    return;
                }
            }
            throw new Error('当前聊天中没有角色回复消息');
        },
        onOpenLightbox: (entry) => renderer.openLightbox(entry),
        onOpenChange: (isOpen) => syncMenuVisuals(settings, isOpen),
    });

    let mountObserver = null;
    const tryMountHosts = () => {
        const ok1 = mountExtensionsMenuItem({
            getSettings,
            onTogglePanel: () => panel.toggle(),
            onQuickToggleEnabled: () => updateSettings({ enabled: !settings.enabled }),
        });
        const ok2 = mountExtensionSettings({
            getSettings,
            onUpdateSettings: updateSettings,
            onOpenPanel: () => panel.open(),
        });
        if (ok1 && ok2 && mountObserver) {
            mountObserver.disconnect();
            mountObserver = null;
        }
    };

    tryMountHosts();
    if (typeof MutationObserver === 'function' && document.body && (!document.getElementById('ig-ext-settings') || !document.getElementById('ig-ext-menu-item'))) {
        mountObserver = new MutationObserver(() => tryMountHosts());
        mountObserver.observe(document.body, { childList: true, subtree: true });
    }

    const ctx = getCtx();
    const unsubs = [];
    const bindEvent = (name, fn) => {
        const evName = ctx?.eventTypes?.[name] ?? ctx?.event_types?.[name];
        if (!evName || typeof ctx?.eventSource?.on !== 'function') return;
        ctx.eventSource.on(evName, fn);
        unsubs.push(() => {
            try { ctx.eventSource.removeListener?.(evName, fn); } catch {}
        });
    };

    bindEvent('MESSAGE_RECEIVED', (mesId) => {
        if (!settings.enabled) return;
        const id = Number(mesId);
        if (!Number.isInteger(id)) return;
        setTimeout(() => {
            pickAndAttachForMessage(id);
        }, 120);
    });

    bindEvent('CHARACTER_MESSAGE_RENDERED', (mesId) => {
        const id = Number(mesId);
        const curChat = getCtx()?.chat;
        if (!Array.isArray(curChat) || !Number.isInteger(id) || !curChat[id]) return;
        const entry = getEntryForMessage(curChat[id], settings);
        if (entry) {
            setTimeout(() => renderer.renderOne(id, entry), 60);
        }
    });

    bindEvent('MESSAGE_SWIPED', (mesId) => {
        const id = Number(mesId);
        const curChat = getCtx()?.chat;
        if (!Array.isArray(curChat) || !Number.isInteger(id) || !curChat[id]) return;
        const msg = curChat[id];
        if (msg.is_user || msg.is_system) return;

        if (settings.swipeBehavior === 'keep') {
            const existing = getEntryForMessage(msg, settings);
            if (existing) {
                setTimeout(() => renderer.renderOne(id, existing), 80);
            }
            return;
        }

        const swipeId = Number.isInteger(msg.swipe_id) ? msg.swipe_id : 0;
        const savedForSwipe = msg.extra?.immich_gallery?.bySwipe?.[swipeId];
        if (savedForSwipe) {
            setTimeout(() => renderer.renderOne(id, savedForSwipe), 80);
        } else if (settings.enabled) {
            setTimeout(() => pickAndAttachForMessage(id), 150);
        }
    });

    bindEvent('CHAT_CHANGED', () => {
        setTimeout(() => {
            const curChat = getCtx()?.chat || [];
            renderer.renderChatAll(curChat);
        }, 150);
    });

    bindEvent('MESSAGE_DELETED', () => {
        setTimeout(() => {
            const curChat = getCtx()?.chat || [];
            renderer.renderChatAll(curChat);
        }, 120);
    });

    bindEvent('APP_READY', () => {
        tryMountHosts();
        const curChat = getCtx()?.chat || [];
        renderer.renderChatAll(curChat);
    });

    if (Array.isArray(ctx?.chat) && ctx.chat.length > 0) {
        setTimeout(() => renderer.renderChatAll(ctx.chat), 200);
    }

    globalThis.STImmichGallery = {
        version: VERSION,
        open: () => panel.open(),
        close: () => panel.close(),
        toggle: () => panel.toggle(),
        setEnabled: (v) => updateSettings({ enabled: Boolean(v) }),
        pickLatest: () => {
            const c = getCtx()?.chat || [];
            for (let i = c.length - 1; i >= 0; i--) {
                if (c[i] && !c[i].is_user && !c[i].is_system) {
                    return pickAndAttachForMessage(i, { force: true });
                }
            }
        },
    };

    runtime = {
        cleanup() {
            if (mountObserver) {
                mountObserver.disconnect();
                mountObserver = null;
            }
            for (const fn of unsubs) fn();
            picker?.dispose();
            panel.dispose();
            renderer.dispose();
            document.getElementById('ig-ext-menu-item')?.remove();
            document.getElementById('ig-topbar-btn')?.remove();
            document.getElementById('ig-ext-settings')?.remove();
            delete globalThis.STImmichGallery;
        },
    };

    return runtime;
}

export async function onActivate() {
    hookTriggered = true;
    startRuntime();
}

export async function onEnable() {
    hookTriggered = true;
    startRuntime();
}

export async function onDisable() {
    hookTriggered = true;
    if (runtime) {
        runtime.cleanup();
        runtime = null;
    }
}

if (typeof globalThis.window !== 'undefined' && typeof globalThis.document !== 'undefined') {
    queueMicrotask(() => {
        if (!hookTriggered && typeof globalThis.SillyTavern?.getContext === 'function') {
            onActivate();
        }
    });
}
