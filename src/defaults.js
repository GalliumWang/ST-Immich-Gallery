export const EXTENSION_NAME = 'ST-Immich-Gallery';
export const SETTINGS_KEY = 'st_immich_gallery';
export const VERSION = '1.1.3';

export const DEFAULT_SERVER_URL = 'http://127.0.0.1:2284';

export const DEFAULT_SYSTEM_PROMPT = [
    'You convert a Chinese/English roleplay (RP) passage into a concise visual image search query for a SigLIP2 photo library search engine.',
    'Rules:',
    '1. Focus ONLY on concrete visual elements of the CURRENT scene: outfit/clothing/fabric/color, hairstyle/hair color, pose/action, facial expression, setting/background, lighting/atmosphere, camera framing.',
    '2. Ignore character names, inner thoughts, flashbacks, and spoken dialogue unless they directly describe what is visible right now.',
    '3. Output ONLY a single concise English phrase of 12 to 28 words (comma-separated visual descriptors). No explanations, no quotes, no prefixes, no markdown.',
].join('\n');

export const DEFAULT_EXCLUDE_REGEXES = [
    '<think>[\\s\\S]*?</think>',
    '<thinking>[\\s\\S]*?</thinking>',
    '```[\\s\\S]*?```',
];

export function createEmptyBranch() {
    return {
        tagsAny: [],
        tagsAll: [],
        tagsNone: [],
        libraryIds: [],
        albumsAny: [],
        albumsAll: [],
        albumsNone: [],
        peopleAny: [],
        peopleAll: [],
        peopleNone: [],
        mediaType: 'ALL',
        isFavorite: null,
        hasTags: null,
        hasAlbums: null,
        hasPeople: null,
        descriptionLike: '',
        descriptionNotLike: '',
        ocrQuery: '',
        fileNameLike: '',
        pathLike: '',
        takenAfter: '',
        takenBefore: '',
        minSizeMB: null,
        maxSizeMB: null,
        minRating: null,
        maxRating: null,
    };
}

export function createDefaultQuery() {
    return {
        mode: 'metadata', // 'metadata' | 'smart' | 'random'
        smartQuery: '',
        smartSize: 100,
        randomSize: 50,
        orderField: 'fileCreatedAt',
        orderDirection: 'desc',
        includeArchived: false,
        branches: [createEmptyBranch()],
        pageSize: 48,
    };
}

export function createDefaultSettings() {
    return {
        enabled: false,
        showTopBarButton: true,
        serverUrl: DEFAULT_SERVER_URL,

        // Display & playback
        displayMode: 'bubble', // 'bubble' | 'floating'
        bubblePosition: 'top', // 'top' | 'bottom'
        bubbleMaxHeight: 420,
        imageQuality: 'preview', // 'preview' | 'original'
        videoAutoplay: true,
        floatingPos: { right: 20, bottom: 84, width: 320, collapsed: false },

        // Selection strategy
        pickStrategy: 'first', // 'first' | 'random_top_n' | 'pinned'
        randomTopN: 10,
        avoidRepeatCount: 10,
        pinnedAsset: null,

        // RP behavior
        swipeBehavior: 'reroll', // 'reroll' | 'keep'
        recentAssetIds: [],
        activeProfileName: '',

        // 2284-compatible search query
        query: createDefaultQuery(),

        // Dynamic AI semantic query extraction
        smartDynamic: {
            enabled: false,
            excludeRegexes: [...DEFAULT_EXCLUDE_REGEXES],
            extractRegex: '',
            extractFallback: 'cleaned', // 'cleaned' | 'skip'
            baseKeywords: '',
            basePosition: 'prefix', // 'prefix' | 'suffix'
            llm: {
                baseUrl: 'http://host.docker.internal:11434',
                apiKey: '',
                model: 'hf.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF:Q4_K_M',
                systemPrompt: DEFAULT_SYSTEM_PROMPT,
                temperature: 0.3,
                maxTokens: 96,
                keepAlive: '1h',
                disableThinking: true,
            },
        },
    };
}

export function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
}

export function mergeWithDefaults(saved) {
    const def = createDefaultSettings();
    if (!saved || typeof saved !== 'object') return def;

    const merged = {
        ...def,
        ...saved,
        floatingPos: { ...def.floatingPos, ...(saved.floatingPos || {}) },
        query: {
            ...def.query,
            ...(saved.query || {}),
            branches: Array.isArray(saved.query?.branches) && saved.query.branches.length > 0
                ? saved.query.branches.map((b) => ({ ...createEmptyBranch(), ...(b || {}) }))
                : [createEmptyBranch()],
        },
        smartDynamic: {
            ...def.smartDynamic,
            ...(saved.smartDynamic || {}),
            excludeRegexes: Array.isArray(saved.smartDynamic?.excludeRegexes)
                ? [...saved.smartDynamic.excludeRegexes]
                : [...def.smartDynamic.excludeRegexes],
            llm: {
                ...def.smartDynamic.llm,
                ...(saved.smartDynamic?.llm || {}),
            },
        },
    };
    return merged;
}

export function extractProfileSnapshot(settings) {
    return {
        displayMode: settings.displayMode,
        bubblePosition: settings.bubblePosition,
        bubbleMaxHeight: settings.bubbleMaxHeight,
        imageQuality: settings.imageQuality,
        videoAutoplay: settings.videoAutoplay,
        pickStrategy: settings.pickStrategy,
        randomTopN: settings.randomTopN,
        avoidRepeatCount: settings.avoidRepeatCount,
        pinnedAsset: deepClone(settings.pinnedAsset),
        swipeBehavior: settings.swipeBehavior,
        query: deepClone(settings.query),
        smartDynamic: deepClone(settings.smartDynamic),
    };
}
