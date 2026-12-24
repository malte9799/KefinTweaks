// KefinTweaks Infinite Scroll
// Adds infinite scrolling to media library pages (Movies, TV, Music)
// Requires: cardBuilder.js module to be loaded before this script

(function () {    
    const RETRY_ATTEMPTS = 3;
    const RETRY_DELAY = 1000;
    
    // Common logging functions
    const LOG = (...args) => globalThis.localStorage?.getItem('kefinTweaksDebug') === 'true' && console.log('[KefinTweaks InfiniteScroll]', ...args);
    const WARN = (...args) => console.warn('[KefinTweaks InfiniteScroll]', ...args);
    const ERR = (...args) => console.error('[KefinTweaks InfiniteScroll]', ...args);
    
    LOG('Initializing...');
    
    // Supported pages (same as headerTabs)
    const SUPPORTED_PAGES = ['tv.html', 'movies.html', 'music.html', 'tv', 'movies', 'music', 'mixed'];
    
    // Media type configurations - Read from centralized config or use defaults
    const MEDIA_CONFIGS = {
        'movies.html': {
            includeItemTypes: 'Movie',
            context: 'movies',
            sortBy: 'SortName,ProductionYear'
        },
        'tv.html': {
            includeItemTypes: 'Series',
            context: 'tvshows',
            sortBy: 'SortName,ProductionYear'
        },
        'music.html': {
            includeItemTypes: 'MusicAlbum',
            context: 'music',
            sortBy: 'SortName,ProductionYear'
        },
        'movies': {
            includeItemTypes: 'Movie',
            context: 'movies',
            sortBy: 'SortName,ProductionYear'
        },
        'tv': {
            includeItemTypes: 'Series',
            context: 'tvshows',
            sortBy: 'SortName,ProductionYear'
        },
        'music': {
            includeItemTypes: 'MusicAlbum',
            context: 'music',
            sortBy: 'SortName,ProductionYear'
        },
        'mixed': {
            includeItemTypes: null,
            context: 'mixed',
            sortBy: 'SortName,ProductionYear'
        }
    };

    const MODERN_LIBRARY_PAGE_IDS = {
        movies: 'moviesPage',
        tv: 'tvshowsPage',
        music: 'musicPage',
        mixed: 'mixed'
    };
    
    // What jellyfin-web queries on tab 0 of each Modern library route. The other tabs
    // (artists, studios, genres, ...) use other endpoints or layouts and are left alone.
    // `view` is part of the native settings key, `otherViews` are valid landing screens.
    const MODERN_VIEWS = {
        movies: {
            view: 'movies', itemTypes: 'Movie', recursive: true, touchButton: 'play',
            otherViews: ['suggestions', 'favorites', 'collections', 'genres', 'studios', 'playlists']
        },
        tv: {
            view: 'series', itemTypes: 'Series', recursive: true, touchButton: 'menu',
            otherViews: ['suggestions', 'upcoming', 'genres', 'studios', 'episodes', 'collections', 'playlists']
        },
        music: {
            view: 'albums', itemTypes: 'MusicAlbum', recursive: true, touchButton: 'play',
            otherViews: ['suggestions', 'albumartists', 'artists', 'playlists', 'songs', 'genres', 'collections']
        },
        mixed: {
            view: 'folders', itemTypes: 'Folder,Movie,Series', recursive: false,
            otherViews: ['suggestions', 'mixed', 'collections', 'playlists']
        }
    };

    // Primary is inferred from the native cards because its shape depends on the items.
    const MODERN_IMAGE_FORMATS = { Thumb: 'thumb', Logo: 'logo', Disc: 'disc', Banner: 'banner' };

    // Material UI styles its buttons and icons through generated class names, which must not be
    // copied, so its default values are repeated here for appended cards. The play button in
    // the middle gets all it needs from the card styles of jellyfin-web.
    const MODERN_LIBRARY_CARD_CSS = `
            :where([data-kefin-library-card]) .cardOverlayButton-br > .MuiIconButton-root {
                flex: 0 0 auto;
                margin: 0;
                padding: 8px;
                border: 0;
                border-radius: 50%;
                font-size: 1.5rem;
            }
            :where([data-kefin-library-card]) .cardOverlayButton-br > .MuiIconButton-sizeSmall {
                padding: 5px;
                font-size: 1.125rem;
            }
            :where([data-kefin-library-card]) .MuiSvgIcon-root.MuiSvgIcon-fontSizeMedium {
                width: 1em;
                height: 1em;
                display: inline-block;
                flex-shrink: 0;
                font-size: 1.5rem;
                user-select: none;
            }
            :where([data-kefin-library-card] .MuiSvgIcon-root) {
                fill: currentcolor;
            }
            :where([data-kefin-library-card]) .playstatebutton-played > .MuiSvgIcon-root,
            :where([data-kefin-library-card]) .ratingbutton-withrating > .MuiSvgIcon-root {
                color: var(--jf-palette-error-main, #f44336);
            }`;

    // Marks everything this script appends, so it can be told apart from native items.
    const APPENDED_ATTR = 'data-kefin-infinite';
    const APPENDED_SELECTOR = `[${APPENDED_ATTR}], [data-kefin-card="true"]`;

    let userId = null;
    const limit = 100;
    
    // Identity of the list the paging state below belongs to
    let stateKey = null;
    let stateLocation = null;
    let stateContainer = null;
    let stateGeneration = 0; // Changes with every reset, so late responses can be recognized
    let hasAppended = false;
    let startIndex = 0;
    let loading = false;
    let hasMore = true;
    let totalRecordCount = null; // Track total items available from API
    let retryCount = 0;
    // scrollState removed - not needed
    let scrollTimeout = null;
    let isScrollTriggered = false; // Prevent multiple triggers
    let isRequestInProgress = false; // Blocking flag to prevent multiple simultaneous requests
    let hasInitialized = false; // Prevent multiple initializations
    let isInitializing = false; // Prevent concurrent initializations
    // # is not a normal sort prefix. Track when that bucket is finished so the next
    // page can continue at A without reusing the # offset.
    let alphaRangeKey = '';
    let hashBucketCount = null;

    // Create loading indicator element
    function createLoadingIndicator() {
        const loadingDiv = document.createElement('div');
        loadingDiv.className = 'infinite-scroll-loading';
        loadingDiv.id = 'infinite-scroll-loading-indicator';
        loadingDiv.innerHTML = `
            <div class="spinner"></div>
            <span>Loading more content...</span>
        `;
        return loadingDiv;
    }
    
    // Show loading indicator
    function showLoadingIndicator() {
        let loadingIndicator = document.getElementById('infinite-scroll-loading-indicator');
        
        if (!loadingIndicator) {
            loadingIndicator = createLoadingIndicator();
            
            // Find the container and append the loading indicator as a sibling
            const container = getContainer();
            if (container && container.parentNode) {
                container.parentNode.insertBefore(loadingIndicator, container.nextSibling);
            } else {
                // Fallback: append to body
                document.body.appendChild(loadingIndicator);
            }
        }
        
        // Show with animation
        setTimeout(() => {
            if (loading) loadingIndicator.classList.add('show');
        }, 10);
        
        LOG('Loading indicator shown');
    }
    
    // Hide loading indicator
    function hideLoadingIndicator() {
        const loadingIndicator = document.getElementById('infinite-scroll-loading-indicator');
        if (loadingIndicator) {
            loadingIndicator.classList.remove('show');
            
            // Remove from DOM after animation
            setTimeout(() => {
                // A new load may have shown it again in the meantime
                if (loadingIndicator.parentNode && !loading) {
                    loadingIndicator.parentNode.removeChild(loadingIndicator);
                }
            }, 300);
            
            LOG('Loading indicator hidden');
        }
    }

    // "1-100 of 1,234", "1-100 von 1.234", "1,234 的 1-100", ...: wording and order depend on
    // the display language, so only the three numbers are used. A plain space separates
    // words in some translations and is only accepted as a thousands separator if needed.
    const COUNT_NUMBER_PATTERNS = [
        /\p{Nd}+(?:[.,'\u2019\u066C\u00A0\u202F]\p{Nd}{2,3})*/gu,
        /\p{Nd}+(?:[.,'\u2019\u066C\s]\p{Nd}{2,3})*/gu
    ];

    function parseLocalizedCount(text) {
        // Zero of the Arabic, Persian, Devanagari, Bengali and Thai digits
        const digits = Array.from(text).filter((char) => /\p{Nd}/u.test(char)).map((char) => {
            const code = char.codePointAt(0);
            if (code < 128) return code - 48;
            const latin = [0x660, 0x6F0, 0x966, 0x9E6, 0xE50].find((zero) => code >= zero && code < zero + 10);
            return latin === undefined ? NaN : code - latin;
        });
        return Number(digits.join(''));
    }

    // Returns the three numbers of a range label ordered as first, last, total, or null.
    function parseCountRange(text) {
        for (const pattern of COUNT_NUMBER_PATTERNS) {
            const numbers = Array.from(String(text || '').matchAll(pattern), (match) => ({
                index: match.index,
                length: match[0].length,
                value: parseLocalizedCount(match[0])
            }));
            if (numbers.length === 3 && numbers.every((number) => Number.isFinite(number.value))) {
                return numbers.sort((a, b) => a.value - b.value);
            }
        }
        return null;
    }

    function formatItemCount(value) {
        if (value == null || value === '?') return value == null ? '' : '?';
        const count = Number(value);
        if (!Number.isFinite(count)) return String(value);
        try {
            return count.toLocaleString(document.documentElement.lang || undefined);
        } catch {
            return count.toLocaleString();
        }
    }
    const MODERN_PAGING_PAGES = ['tv', 'movies', 'music', 'mixed'];
    let pagingObserver = null;
    let pagingApplyScheduled = false;

    function isInfiniteScrollEnabled() {
        return window.KefinTweaksConfig?.scripts?.infiniteScroll !== false;
    }

    function getInfiniteScrollOptions() {
        const options = window.KefinTweaksConfig?.infiniteScroll;
        if (!options || typeof options !== 'object' || Array.isArray(options)) {
            return { hidePageControls: false, onlyShowTotalItemCount: false, showFollowingAlphaLetters: false };
        }
        return {
            hidePageControls: options.hidePageControls === true,
            onlyShowTotalItemCount: options.onlyShowTotalItemCount === true,
            showFollowingAlphaLetters: options.showFollowingAlphaLetters === true
        };
    }

    function isMainLibraryPagingPage() {
        const page = document.documentElement.dataset.activePage || '';
        return MODERN_PAGING_PAGES.includes(page);
    }

    function modernPagingHeader() {
        if (!isMainLibraryPagingPage()) return null;
        return document.querySelector('header.MuiAppBar-root');
    }

    function pageControlHideCss() {
        if (!getInfiniteScrollOptions().hidePageControls) return '';
        // Without a tab in the URL another view can be the landing screen. Nothing is appended
        // there, so its page buttons are still needed.
        const modernButtons = isModernLibraryUi() && getCurrentPage() && !isModernDefaultView(getCurrentPage())
            ? []
            : MODERN_PAGING_PAGES.flatMap((page) => ['NavigateBeforeIcon', 'NavigateNextIcon'].map((icon) =>
                `html[data-active-page="${page}"] header.MuiAppBar-root .MuiToolbar-root button:has(> [data-testid="${icon}"])`));
        // Separate rules: a browser without :has() would drop the whole selector list.
        return `
            .libraryPage:not(.hide) .paging .listPaging .btnPreviousPage,
            .libraryPage:not(.hide) .paging .listPaging .btnNextPage {
                display: none !important;
            }
            ${modernButtons.length ? `${modernButtons.join(',\n')} { display: none !important; }` : ''}
        `;
    }

    // Add CSS to hide paging controls when infinite scroll is active
    function addInfiniteScrollCSS() {
        if (!isInfiniteScrollEnabled()) {
            LOG('Infinite scroll disabled in configuration, skipping CSS addition');
            return;
        }

        const styleId = 'infinite-scroll-paging-hide';
        let style = document.getElementById(styleId);
        if (!style) {
            style = document.createElement('style');
            style.id = styleId;
            document.head.appendChild(style);
        }

        const css = `
            ${pageControlHideCss()}

            ${MODERN_LIBRARY_CARD_CSS}

            /* Infinite scroll loading indicator */
            .infinite-scroll-loading {
                display: flex;
                flex-direction: column;
                gap: 10px;
                justify-content: center;
                align-items: center;
                padding: 20px;
                margin: 20px 0;
                border-radius: 8px;
                font-size: 14px;
                color: #666;
                opacity: 0;
                transition: opacity 0.3s ease;
            }
            
            .infinite-scroll-loading.show {
                opacity: 1;
            }
            
            .infinite-scroll-loading .spinner {
                width: 20px;
                height: 20px;
                border: 2px solid #f3f3f3;
                border-top: 2px solid #3498db;
                border-radius: 50%;
                animation: infinite-scroll-spin 1s linear infinite;
                margin-right: 10px;
            }
            
            @keyframes infinite-scroll-spin {
                0% { transform: rotate(0deg); }
                100% { transform: rotate(360deg); }
            }
        `;
        if (style.textContent !== css) style.textContent = css;
        
        LOG('Added CSS to hide paging controls for infinite scroll');
    }

    function countLabelScopes() {
        const scopes = [];
        const view = getLibraryViewRoot();
        if (view) scopes.push(view);
        const libraryPage = document.querySelector('.libraryPage:not(.hide)');
        if (libraryPage && !scopes.includes(libraryPage)) scopes.push(libraryPage);
        const header = modernPagingHeader();
        if (header && !scopes.includes(header)) scopes.push(header);
        return scopes;
    }

    function isPagingCountLabel(el) {
        if (!el) return false;
        if (el.matches('.listPaging > span')) return true;
        if (!el.classList.contains('MuiChip-label')) return false;
        return parseCountRange(el.textContent) !== null
            || el.dataset.kefinTotalCount === 'true';
    }

    function forEachCountLabel(callback) {
        const seen = new Set();
        countLabelScopes().forEach((scope) => {
            scope.querySelectorAll('.listPaging > span, .MuiChip-label').forEach((el) => {
                if (seen.has(el) || !isPagingCountLabel(el)) return;
                seen.add(el);
                callback(el);
            });
        });
    }

    function totalFromLabel(el) {
        return parseCountRange(el?.textContent)?.[2].value ?? null;
    }

    // Put new numbers into the native text so its wording and order stay translated.
    function formatCountRange(text, shownCount, total) {
        const range = parseCountRange(text);
        const values = ['1', formatItemCount(shownCount), formatItemCount(total)];
        if (!range) return `${values[0]}-${values[1]} of ${values[2]}`;
        return range
            .map((number, i) => ({ ...number, next: values[i] }))
            .sort((a, b) => b.index - a.index)
            .reduce((result, number) => result.slice(0, number.index) + number.next
                + result.slice(number.index + number.length), String(text));
    }

    function renderCountLabel(el, shownCount, total) {
        if (!el) return;
        if (getInfiniteScrollOptions().onlyShowTotalItemCount) {
            const raw = total == null || total === '?' ? totalFromLabel(el) : total;
            const next = raw == null || raw === '?' ? raw : formatItemCount(raw);
            if (!next) return;
            el.dataset.kefinTotalCount = 'true';
            if (el.textContent !== next) el.textContent = next;
            return;
        }
        if (shownCount == null || total == null) return;
        delete el.dataset.kefinTotalCount;
        el.textContent = formatCountRange(el.textContent, shownCount, total);
    }

    function applyTotalCountLabels() {
        if (!isInfiniteScrollEnabled() || !getInfiniteScrollOptions().onlyShowTotalItemCount) return;
        if (!getLibraryViewRoot() && !modernPagingHeader()) return;
        forEachCountLabel((el) => {
            const total = totalFromLabel(el);
            if (!total) return;
            renderCountLabel(el, null, total);
        });
    }

    function scheduleApplyTotalCountLabels() {
        if (pagingApplyScheduled) return;
        pagingApplyScheduled = true;
        requestAnimationFrame(() => {
            pagingApplyScheduled = false;
            applyTotalCountLabels();
        });
    }

    function disconnectPagingObserver() {
        if (pagingObserver) {
            pagingObserver.disconnect();
            pagingObserver = null;
        }
    }

    function syncPagingPresentation() {
        addInfiniteScrollCSS();
        disconnectPagingObserver();
        if (!isInfiniteScrollEnabled() || !getInfiniteScrollOptions().onlyShowTotalItemCount) return;
        const root = getLibraryViewRoot() || document.querySelector('.libraryPage:not(.hide)');
        const header = modernPagingHeader();
        if (!root && !header) return;
        applyTotalCountLabels();
        pagingObserver = new MutationObserver(() => {
            scheduleApplyTotalCountLabels();
        });
        const observe = { subtree: true, childList: true, characterData: true };
        if (root) pagingObserver.observe(root, observe);
        if (header && header !== root) pagingObserver.observe(header, observe);
    }

    // Wait for ApiClient to be available
    function waitForApiClient() {
        return new Promise((resolve) => {
            if (typeof ApiClient !== 'undefined' && ApiClient._serverInfo && ApiClient._serverInfo.UserId) {
                LOG('ApiClient ready, userId:', ApiClient._serverInfo.UserId);
                resolve();
            } else {
                LOG('Waiting for ApiClient...');
                setTimeout(() => waitForApiClient().then(resolve), 100);
            }
        });
    }
    
    // Wait for cardBuilder to be available
    function waitForCardBuilder() {
        return new Promise((resolve) => {
            if (typeof window.cardBuilder !== 'undefined' && window.cardBuilder.buildCard) {
                LOG('cardBuilder ready');
                resolve();
            } else {
                LOG('Waiting for cardBuilder...');
                setTimeout(() => waitForCardBuilder().then(resolve), 100);
            }
        });
    }

    // Page detection function (same as headerTabs)
    function getCurrentPage() {
        const hash = window.location.hash;
        const hashMatches = hash.match(/#\/([^?]+)/g);
        
        if (!hashMatches || hashMatches.length === 0) {
            LOG('No hash matches found for:', hash);
            return null;
        }
        
        for (const match of hashMatches) {
            const pageFromHash = match.replace('#/', '');
            if (SUPPORTED_PAGES.includes(pageFromHash)) {
                return pageFromHash;
            }
        }
        return null;
    }
    
    // Get current tab index from URL
    function getCurrentTab() {
        const hash = window.location.hash;
        let searchParams = '';
        
        if (hash.includes('?')) {
            searchParams = hash.split('?')[1];
        } else {
            searchParams = window.location.search.substring(1);
        }
        
        const urlParams = new URLSearchParams(searchParams);
        const tabParam = urlParams.get('tab');
        return tabParam ? parseInt(tabParam, 10) : 0;
    }
    
    // State persistence functions - REMOVED
    // We don't need to store scroll state as it can cause issues with infinite scroll behavior
    
    function getParentId() {
        const match = window.location.hash.match(/topParentId=([^&]+)/);
        return match ? match[1] : null;
    }

    // Get current sort settings from Jellyfin's localStorage keys
    function getCurrentSortSettings() {
        const userId = ApiClient.getCurrentUserId();
        const parentId = getParentId();
        const page = getCurrentPage();
        
        if (!userId || !parentId || !page) {
            LOG('Missing required IDs for sort detection:', { userId, parentId, page });
            return null;
        }
        
        // Map page to media type
        const mediaTypeMap = {
            'movies.html': 'movies',
            'movies': 'movies',
            'tv.html': 'series',
            'tv': 'series'
        };
        
        const mediaType = mediaTypeMap[page];
        if (!mediaType) {
            LOG('Unsupported page for sort detection:', page);
            return null;
        }
        
        // Build localStorage keys
        const storageKey = `${userId}-${parentId}-${mediaType}`;
        const filterKey = `${userId}-${parentId}-${mediaType}-filter`;
        
        LOG('Looking for sort settings in localStorage keys:', { storageKey, filterKey });
        
        try {
            // Get main sort settings
            const sortData = JSON.parse(localStorage.getItem(storageKey) || '{}');
            const filterData = JSON.parse(localStorage.getItem(filterKey) || '{}');
            
            LOG('Found sort data:', sortData);
            LOG('Found filter data:', filterData);
            
            return {
                sortBy: sortData.SortBy || 'SortName,ProductionYear',
                sortOrder: sortData.SortOrder || 'Ascending',
                filters: filterData.Filters || '',
                years: filterData.Years || '',
                genres: filterData.Genres || '',
                tags: filterData.Tags || '',
                nameStartsWith: sortData.NameStartsWith || ''
            };
        } catch (error) {
            ERR('Error parsing sort settings from localStorage:', error);
            return null;
        }
    }

    function isModernLibraryUi() {
        return window.KefinTweaksUtils?.isModernUI?.() === true;
    }

    // Tab 0 is shown when the URL says so, or when it names no tab and the user has not
    // picked another landing screen for this library (jellyfin-web getDefaultViewIndex).
    function isModernDefaultView(page) {
        if (!MODERN_VIEWS[page] || getCurrentTab() !== 0) return false;
        if (/[?&]tab=/.test(window.location.hash)) return true;
        if (typeof ApiClient === 'undefined') return true; // Asked again once the list exists
        const landing = localStorage.getItem(`${ApiClient.getCurrentUserId()}-landing-${getParentId()}`);
        return !MODERN_VIEWS[page].otherViews.includes(landing);
    }

    function getModernSettingsKey(page) {
        return `${MODERN_VIEWS[page].view} - ${getParentId()}`;
    }

    // Library view settings of the Modern layout. The key only exists after a first change.
    function getModernViewSettings(page) {
        try {
            const stored = JSON.parse(localStorage.getItem(getModernSettingsKey(page)));
            if (stored && typeof stored === 'object') return stored;
        } catch (error) {
            WARN('Ignoring unreadable library view settings:', error);
        }
        return {
            ShowTitle: true,
            ShowYear: true,
            ImageType: 'Primary',
            CardLayout: false,
            SortBy: ['SortName'],
            SortOrder: 'Ascending',
            StartIndex: 0
        };
    }

    // Same query as jellyfin-web useGetItemsViewByType. The server splits names at | because
    // they can contain commas, and splits everything else at commas.
    function buildModernQuery(page, settings) {
        const view = MODERN_VIEWS[page];
        const filters = settings.Filters || {};
        const list = (value, separator = ',') => (Array.isArray(value) && value.length ? value.join(separator) : undefined);
        const has = (group, name) => (Array.isArray(filters[group]) && filters[group].includes(name) ? true : undefined);
        const imageType = settings.ImageType || 'Primary';
        const query = {
            UserId: ApiClient.getCurrentUserId(),
            ParentId: getParentId(),
            IncludeItemTypes: view.itemTypes,
            Recursive: view.recursive,
            SortBy: list(settings.SortBy) || 'SortName',
            SortOrder: settings.SortOrder || 'Ascending',
            Fields: 'PrimaryImageAspectRatio,MediaSourceCount',
            ImageTypeLimit: 1,
            EnableImageTypes: Array.from(new Set([imageType, 'Primary', 'Backdrop', 'Thumb'])).join(','),
            Limit: limit,
            HasSubtitles: has('Features', 'HasSubtitles'),
            HasTrailer: has('Features', 'HasTrailer'),
            HasSpecialFeature: has('Features', 'HasSpecialFeature'),
            HasThemeSong: has('Features', 'HasThemeSong'),
            HasThemeVideo: has('Features', 'HasThemeVideo'),
            // IsMissing and IsUnaired only apply to the native Episodes tab.
            ParentIndexNumber: has('EpisodeFilter', 'ParentIndexNumber') ? 0 : undefined,
            IsHd: has('VideoBasicFilter', 'IsSD') ? false : has('VideoBasicFilter', 'IsHD'),
            Is4K: has('VideoBasicFilter', 'Is4K'),
            Is3D: has('VideoBasicFilter', 'Is3D'),
            SeriesStatus: list(filters.SeriesStatus),
            VideoTypes: list(filters.VideoTypes),
            Filters: list(filters.Status),
            Genres: list(filters.Genres, '|'),
            OfficialRatings: list(filters.OfficialRatings, '|'),
            Tags: list(filters.Tags, '|'),
            Years: list(filters.Years),
            StudioIds: list(filters.StudioIds),
            AudioLanguages: list(filters.AudioLanguages),
            SubtitleLanguages: list(filters.SubtitleLanguages)
        };
        Object.keys(query).forEach((key) => query[key] === undefined && delete query[key]);
        return query;
    }

    function getLibraryViewRoot() {
        const page = getCurrentPage();
        if (!page) return null;

        if (isModernLibraryUi()) {
            if (!isModernDefaultView(page)) return null;
            const pageId = MODERN_LIBRARY_PAGE_IDS[page];
            if (!pageId) return null;
            return document.getElementById(pageId);
        }

        const libraryPage = document.querySelector(".libraryPage:not(.hide)");
        if (!libraryPage) return null;

        if (page === 'tv.html' || page === 'tv') {
            return libraryPage.querySelector("#seriesTab.is-active");
        }
        if (page === 'movies.html' || page === 'movies') {
            return libraryPage.querySelector("#moviesTab.is-active");
        }
        return null;
    }

    function readSelectedAlphaPickerValue(root) {
        if (!root) return null;
        const selectedButton = root.querySelector(".alphaPickerButton-selected, .alphaPicker-fixed-right [aria-pressed='true']");
        if (!selectedButton) return null;
        const dataValue = selectedButton.getAttribute('data-value') || selectedButton.value;
        return dataValue ? dataValue : null;
    }

    // Selected letter from the side alpha picker. Jellyfin stores it as NameStartsWith.
    function getCurrentAlphaPicker() {
        const view = getLibraryViewRoot();
        const fromView = readSelectedAlphaPickerValue(view);
        if (fromView) {
            LOG('Found alpha picker selection:', fromView);
            return { value: fromView, sawPicker: true };
        }

        const libraryPage = document.querySelector(".libraryPage:not(.hide)");
        const fromPage = readSelectedAlphaPickerValue(libraryPage);
        if (fromPage) {
            LOG('Found alpha picker selection:', fromPage);
            return { value: fromPage, sawPicker: true };
        }

        const sawPicker = [view, libraryPage].some((scope) => scope?.querySelector(".alphaPickerButton, .alphaPickerRow"));
        return { value: null, sawPicker };
    }

    function primarySortField(sortBy) {
        return String(sortBy || '').split(',')[0].trim().toLowerCase();
    }

    function isSortNameSort(sortBy) {
        const field = primarySortField(sortBy);
        return field === 'sortname' || field === 'name';
    }

    function isDescendingSort(sortOrder) {
        return String(sortOrder || '').toLowerCase() === 'descending';
    }

    function nextAlphaLetter(letter) {
        const value = String(letter || '').trim().toUpperCase();
        if (value.length !== 1 || value < 'A' || value > 'Y') return null;
        return String.fromCharCode(value.charCodeAt(0) + 1);
    }

    function normalizeAlphaLetter(letter) {
        const value = String(letter || '').trim();
        if (value === '#') return '#';
        if (/^[a-zA-Z]$/.test(value)) return value.toUpperCase();
        return value;
    }

    /**
     * Widen a selected alpha-picker letter across the rest of a SortName list.
     * Ascending uses NameStartsWithOrGreater. Descending uses NameLessThan on the
     * next letter, and Z drops the letter filter because the descending library
     * already starts there. # stays an exact bucket until it is exhausted.
     */
    function resolveAlphaQuery(nameStartsWith, sortBy, sortOrder, displayedCount) {
        const letter = normalizeAlphaLetter(nameStartsWith);
        const identity = [letter, sortBy, sortOrder, getParentId(), getCurrentPage(), getCurrentTab()].join('|');
        if (identity !== alphaRangeKey) {
            alphaRangeKey = identity;
            hashBucketCount = null;
        }

        if (!letter || !isSortNameSort(sortBy) || !getInfiniteScrollOptions().showFollowingAlphaLetters) {
            return letter
                ? { mode: 'exact', startIndex: displayedCount, nameStartsWith: letter }
                : { mode: 'none', startIndex: displayedCount };
        }

        const descending = isDescendingSort(sortOrder);
        if (letter === '#') {
            if (!descending && hashBucketCount != null) {
                return { mode: 'after-hash', startIndex: Math.max(0, displayedCount - hashBucketCount), nameStartsWithOrGreater: 'A' };
            }
            return { mode: descending ? 'exact' : 'hash', startIndex: displayedCount, nameStartsWith: '#' };
        }

        if (!/^[A-Z]$/.test(letter)) {
            return { mode: 'exact', startIndex: displayedCount, nameStartsWith: letter };
        }

        if (!descending) {
            return { mode: 'or-greater', startIndex: displayedCount, nameStartsWithOrGreater: letter };
        }

        const next = nextAlphaLetter(letter);
        if (!next) {
            return { mode: 'unbounded', startIndex: displayedCount };
        }
        return { mode: 'less-than', startIndex: displayedCount, nameLessThan: next };
    }

    function applyAlphaQuery(apiParams, query) {
        delete apiParams.NameStartsWith;
        delete apiParams.NameStartsWithOrGreater;
        delete apiParams.NameLessThan;
        // jellyfin-web maps # to everything sorted before A. No name starts with "#".
        if (query.nameStartsWith === '#') apiParams.NameLessThan = 'A';
        else if (query.nameStartsWith) apiParams.NameStartsWith = query.nameStartsWith;
        if (query.nameStartsWithOrGreater) apiParams.NameStartsWithOrGreater = query.nameStartsWithOrGreater;
        if (query.nameLessThan) apiParams.NameLessThan = query.nameLessThan;
        apiParams.StartIndex = query.startIndex;
    }

    // Grid cards are direct children. A modern list wraps every row, so count those rows.
    function renderedItemCount(container) {
        if (!container) return 0;
        const listHost = listRowHost(container);
        if (listHost) return listHost.querySelectorAll(':scope > .listItem').length;
        // The Modern container can also hold the "no items" message.
        if (isModernLibraryUi()) return container.querySelectorAll(':scope > .card').length;
        return container.children.length;
    }

    // Get current start index based on existing items count
    function getCurrentStartIndex() {
        const container = getContainer();
        if (!container) return 0;

        // A native Modern page N stays in the settings, so the list on screen starts there.
        const page = getCurrentPage();
        const firstIndex = isModernLibraryUi() ? Number(getModernViewSettings(page).StartIndex) || 0 : 0;
        const nextIndex = firstIndex + renderedItemCount(container);
        LOG('Current start index based on existing items:', nextIndex);

        return nextIndex;
    }

    // Update pagination display to show current range
    function updatePaginationDisplay() {
        const container = getContainer();
        if (!container) return;

        const currentItemsCount = renderedItemCount(container);
        const totalCount = totalRecordCount || '?';
        const showTotalOnly = getInfiniteScrollOptions().onlyShowTotalItemCount;

        forEachCountLabel((el) => {
            if (showTotalOnly) {
                const total = totalCount !== '?' ? totalCount : totalFromLabel(el);
                renderCountLabel(el, currentItemsCount, total);
                return;
            }
            if (el.matches('.listPaging > span')) {
                renderCountLabel(el, currentItemsCount, totalCount);
            }
        });
        LOG('Updated pagination display:', { currentItemsCount, totalCount, showTotalOnly });
    }

    function getContainer() {
        const activeTab = getLibraryViewRoot();
        if (!activeTab) return null;

        const container = activeTab.querySelector(".itemsContainer");
        if (!container) return null;

        return container;
    }

    /**
     * Infer card format from existing cards in the items container.
     * @param {Element} container
     * @returns {string|null} 'backdrop'|'square'|'banner'|'portrait'|null
     */
    function inferCardFormatFromContainer(container) {
        if (!container) return null;
        const existing = container.querySelector('.card');
        if (!existing) return null;

        if (existing.classList.contains('backdropCard') || existing.classList.contains('overflowBackdropCard')) {
            return 'backdrop';
        }
        if (existing.classList.contains('squareCard') || existing.classList.contains('overflowSquareCard')) {
            return 'square';
        }
        if (existing.classList.contains('bannerCard') || existing.classList.contains('overflowBannerCard')) {
            return 'banner';
        }
        if (existing.classList.contains('portraitCard') || existing.classList.contains('overflowPortraitCard')) {
            return 'portrait';
        }
        return null;
    }

    function listRowHost(container) {
        if (!container) return null;
        if (container.querySelector(':scope > .listItem')) return container;
        const nested = container.querySelector('.listItem');
        if (nested && nested.parentElement && container.contains(nested)) return nested.parentElement;
        if (container.classList.contains('vertical-list')) return container;
        return null;
    }

    function inferCardDisplayFromContainer(container) {
        const card = container && container.querySelector('.card');
        const cardBox = card && card.querySelector('.cardBox');
        if (!card || !cardBox) return null;
        const showTitle = Array.from(card.querySelectorAll('.cardText-first')).some((el) => !el.closest('.innerCardFooter'));
        const showYear = !!card.querySelector('.cardText-secondary')
            || Array.from(card.querySelectorAll('.innerCardFooter .cardText')).some((el) => !el.querySelector('.itemProgressBar'));
        return {
            showTitle: showTitle,
            showYear: showYear,
            visualCardBox: cardBox.classList.contains('visualCardBox')
        };
    }

    async function loadMore() {
        LOG('LoadMore called:', { loading, hasMore, isRequestInProgress, isScrollTriggered });
        
        syncViewState();
        if (loading || !hasMore || isRequestInProgress) {
            LOG('LoadMore blocked:', { loading, hasMore, isRequestInProgress });
            return;
        }
        
        const container = getContainer();
        if (!container) {
            LOG('LoadMore blocked: no eligible items container');
            return;
        }
        if (renderedItemCount(container) === 0) {
            LOG('LoadMore blocked: No items in container yet (page still loading)');
            return;
        }
        
        LOG('Starting loadMore request...');
        // A reset hands the flags to the next list, so a load may only touch them while its
        // own generation is current.
        const generation = stateGeneration;
        const isStale = () => {
            syncViewState();
            return generation !== stateGeneration;
        };
        let isRetryScheduled = false;
        loading = true;
        isRequestInProgress = true;
        
        // Show loading indicator
        showLoadingIndicator();

        try {
            // Wait for ApiClient to be ready
            if (!userId) {
                LOG('Waiting for ApiClient before loading...');
                await waitForApiClient();
            }
            
            // Wait for cardBuilder to be ready
            await waitForCardBuilder();
            if (isStale()) return;

            const page = getCurrentPage();
            const tab = getCurrentTab();
            const parentId = getParentId();
            if (!parentId) {
                WARN("No topParentId found in URL");
                return;
            }

            const mediaConfig = MEDIA_CONFIGS[page];
            if (!mediaConfig) {
                WARN("No media configuration found for page:", page);
                return;
            }

            // Get current start index based on existing items
            startIndex = getCurrentStartIndex();

            const modernSettings = isModernLibraryUi() ? getModernViewSettings(page) : null;
            let apiParams;
            let nameStartsWith;
            if (modernSettings) {
                apiParams = buildModernQuery(page, modernSettings);
                // The letter still applies when the native picker is not rendered.
                nameStartsWith = modernSettings.Alphabet || '';
            } else {
                // Get current sort settings from localStorage
                const sortSettings = getCurrentSortSettings();
                apiParams = {
                    SortBy: mediaConfig.sortBy, // fallback
                    SortOrder: "Ascending", // fallback
                    Recursive: true,
                    Fields: "PrimaryImageAspectRatio,MediaSourceCount",
                    ImageTypeLimit: 1,
                    EnableImageTypes: "Primary,Backdrop,Banner,Thumb",
                    ParentId: parentId,
                    StartIndex: startIndex,
                    Limit: limit
                };
                if (mediaConfig.includeItemTypes) {
                    apiParams.IncludeItemTypes = mediaConfig.includeItemTypes;
                }

                // Apply detected sort settings if available
                if (sortSettings) {
                    LOG('Using detected sort settings:', sortSettings);
                    apiParams.SortBy = sortSettings.sortBy;
                    apiParams.SortOrder = sortSettings.sortOrder;
                    
                    // Add filter parameters if they exist
                    if (sortSettings.filters) {
                        apiParams.Filters = sortSettings.filters;
                    }
                    if (sortSettings.years) {
                        apiParams.Years = sortSettings.years;
                    }
                    if (sortSettings.genres) {
                        apiParams.Genres = sortSettings.genres;
                    }
                    if (sortSettings.tags) {
                        apiParams.Tags = sortSettings.tags;
                    }
                } else {
                    LOG('Using fallback sort settings');
                }

                const alphaPicker = getCurrentAlphaPicker();
                nameStartsWith = alphaPicker.value
                    || (!alphaPicker.sawPicker && sortSettings?.nameStartsWith)
                    || '';
            }

            // Widen the selected letter across the rest of a SortName list.
            let alphaQuery = resolveAlphaQuery(nameStartsWith, apiParams.SortBy, apiParams.SortOrder, startIndex);
            applyAlphaQuery(apiParams, alphaQuery);
            LOG('Alpha query:', alphaQuery);

            // The user route is a compatibility alias that ignores newer filters (languages).
            const path = modernSettings ? 'Items' : "Users/" + ApiClient.getCurrentUserId() + "/Items";
            let displayedCount = startIndex;
            let fetchAnotherRange = true;
            while (fetchAnotherRange) {
                fetchAnotherRange = false;
                const url = ApiClient.getUrl(path, apiParams);
                LOG('Loading more items:', { page, tab, startIndex: alphaQuery.startIndex, limit, url, mode: alphaQuery.mode });

                const result = await ApiClient.getJSON(url);
                // The native view may also have replaced its items without a settings change.
                if (isStale() || getCurrentStartIndex() !== displayedCount) {
                    LOG('Discarding a response for a list that is no longer shown');
                    return;
                }
                const items = result.Items || [];
                const queryOffset = alphaQuery.startIndex + items.length;

                if (items.length > 0) {
                    appendItems(container, items, modernSettings);
                    displayedCount = getCurrentStartIndex();
                }

                // # is its own bucket. Once it is exhausted, continue at A in this same load.
                if (alphaQuery.mode === 'hash') {
                    const hashDone = items.length === 0
                        || (result.TotalRecordCount != null && queryOffset >= result.TotalRecordCount);
                    if (hashDone) {
                        hashBucketCount = queryOffset;
                        alphaQuery = { mode: 'after-hash', startIndex: 0, nameStartsWithOrGreater: 'A' };
                        applyAlphaQuery(apiParams, alphaQuery);
                        fetchAnotherRange = true;
                        LOG('Hash bucket exhausted, continuing from A');
                        continue;
                    }
                }

                if (result.TotalRecordCount !== undefined) {
                    if (alphaQuery.mode === 'after-hash' && hashBucketCount != null) {
                        totalRecordCount = hashBucketCount + result.TotalRecordCount;
                        hasMore = queryOffset < result.TotalRecordCount;
                    } else {
                        totalRecordCount = result.TotalRecordCount;
                        hasMore = queryOffset < totalRecordCount;
                    }
                    LOG('hasMore updated based on total count:', {
                        queryOffset,
                        totalRecordCount,
                        hasMore,
                        mode: alphaQuery.mode
                    });
                } else {
                    totalRecordCount = null;
                    hasMore = items.length >= limit;
                    LOG('hasMore updated using fallback logic:', {
                        itemsLength: items.length,
                        limit,
                        hasMore
                    });
                }

                if (!items.length) {
                    hasMore = false;
                    LOG('No more items to load (empty result)');
                }

                startIndex = queryOffset;
                updatePaginationDisplay();
                LOG('Loaded items successfully:', {
                    loaded: items.length,
                    startIndex,
                    totalRecordCount,
                    hasMore,
                    mode: alphaQuery.mode
                });
            }

            retryCount = 0;
            
        } catch (err) {
            if (generation !== stateGeneration) return;
            ERR("Infinite scroll load error", err);
            
            // Retry logic
            if (retryCount < RETRY_ATTEMPTS) {
                retryCount++;
                WARN(`Retrying loadMore (attempt ${retryCount}/${RETRY_ATTEMPTS})`);
                // Stay locked until then, or scrolling would start a second load
                isRetryScheduled = true;
                setTimeout(() => {
                    if (generation !== stateGeneration) return;
                    loading = false;
                    isRequestInProgress = false;
                    hideLoadingIndicator();
                    loadMore();
                }, RETRY_DELAY * retryCount);
            } else {
                ERR("Max retry attempts reached, giving up");
                hasMore = false;
            }
        } finally {
            if (generation === stateGeneration && !isRetryScheduled) {
                loading = false;
                isRequestInProgress = false;
                
                // Hide loading indicator
                hideLoadingIndicator();
            }
        }
    }

    // Native tooltips are translated. The other two buttons are translated by the web client.
    function readNativeButtonTitles(container) {
        return [
            ['[data-action="play"], [data-action="resume"]', '[data-action="play"]'],
            ['[data-action="menu"]', '[data-action="menu"]']
        ]
            .map(([ours, native]) => [
                ours,
                container.querySelector(`.card:not([data-kefin-card]) ${native}`)?.getAttribute('title')
            ])
            .filter(([, title]) => title);
    }

    function appendItems(container, items, modernSettings) {
        const cardBuilder = window.cardBuilder;
        const listHost = listRowHost(container);
        const asList = listHost && typeof cardBuilder.createListItemCard === 'function';
        const host = asList ? listHost : container;
        const indexBase = asList ? listHost.querySelectorAll(':scope > .listItem').length : container.children.length;

        let build;
        if (asList) {
            build = (item) => cardBuilder.createListItemCard(item);
        } else {
            const cardFormat = MODERN_IMAGE_FORMATS[modernSettings?.ImageType] || inferCardFormatFromContainer(container);
            const cardDisplay = modernSettings
                ? {
                    showTitle: !!modernSettings.ShowTitle,
                    showYear: !!modernSettings.ShowYear,
                    visualCardBox: !!modernSettings.CardLayout
                }
                : inferCardDisplayFromContainer(container);
            LOG('Inferred card format from container:', cardFormat, cardDisplay);
            if (modernSettings && typeof cardBuilder.buildModernLibraryCard === 'function') {
                const { touchButton } = MODERN_VIEWS[getCurrentPage()];
                const titles = readNativeButtonTitles(container);
                build = (item) => {
                    // The mixed view only offers playback for videos.
                    const button = touchButton || (item.MediaType === 'Video' ? 'play' : null);
                    const card = cardBuilder.buildModernLibraryCard(item, cardFormat, cardDisplay, { touchButton: button });
                    titles.forEach(([selector, title]) => {
                        const target = card.querySelector(selector);
                        if (target) target.title = title;
                    });
                    return card;
                };
            } else {
                build = (item) => (cardDisplay
                    ? cardBuilder.buildCard(item, false, cardFormat, null, false, null, cardDisplay)
                    : cardBuilder.buildCard(item, false, cardFormat));
            }
        }

        LOG('Appending items:', { itemCount: items.length, indexBase, asList });
        items.forEach((item, index) => {
            const element = build(item);
            element.setAttribute('data-index', indexBase + index);
            element.setAttribute(APPENDED_ATTR, 'true');
            host.appendChild(element);
        });
        hasAppended = true;

        if (typeof cardBuilder.registerLazyImagesIn === 'function') {
            cardBuilder.registerLazyImagesIn(container);
        }
    }

    function setupScrollWatcher() {
        // Remove any existing scroll listener
        window.removeEventListener("scroll", handleScroll);
        
        // Add throttled scroll listener
        window.addEventListener("scroll", handleScroll);
        // usehooks-ts sends this whenever jellyfin-web changes the library view settings
        window.addEventListener('local-storage', syncViewState);
        LOG('Scroll watcher setup complete');
    }
    
    function handleScroll() {
        // Throttle scroll events - only check every 100ms
        if (scrollTimeout) {
            clearTimeout(scrollTimeout);
        }
        
        scrollTimeout = setTimeout(() => {
            checkScrollPosition();
        }, 100);
    }
    
    function checkScrollPosition() {
        // A new list may be on screen, for which the flags below are outdated
        syncViewState();

        // Don't trigger if already loading, no more items, or request in progress
        if (loading || !hasMore || isScrollTriggered || isRequestInProgress) {
            return;
        }
        
        // Don't trigger when not on a supported page
        const container = getContainer();
        if (!container) {
            return;
        }
        
        // Don't trigger if there are no items in the container (page still loading)
        const existingItemsCount = container.children.length;
        if (existingItemsCount === 0) {
            LOG('Scroll check blocked: No items in container yet (page still loading)');
            return;
        }

        const scrollTop = window.scrollY || document.documentElement.scrollTop;
        const windowHeight = window.innerHeight;
        const documentHeight = document.documentElement.scrollHeight;
        
        // Calculate distance from bottom - trigger when one viewport height away
        const distanceFromBottom = documentHeight - (scrollTop + windowHeight);
        const triggerThreshold = windowHeight; // One viewport height from bottom
        
        if (distanceFromBottom <= triggerThreshold) {
            isScrollTriggered = true;
            LOG('Triggering loadMore from scroll (one viewport height from bottom)');
            const generation = stateGeneration;
            loadMore().finally(() => {
                // Reset trigger flag after load completes
                setTimeout(() => {
                    if (generation !== stateGeneration) return;
                    isScrollTriggered = false;
                    LOG('Scroll trigger flag reset');
                }, 1000); // Wait 1 second before allowing next trigger
            });
        }
    }

    // Everything that decides which items the current view lists
    function getViewSettingsSignature(page) {
        if (isModernLibraryUi()) return localStorage.getItem(getModernSettingsKey(page));
        return JSON.stringify([getCurrentSortSettings(), getCurrentAlphaPicker().value]);
    }

    // Start over when the library, tab, view settings or the list element changed. Cheap and
    // idempotent, because navigation hooks run several times for one navigation.
    function syncViewState() {
        const page = getCurrentPage();
        const container = page ? getContainer() : null;
        const location = [isModernLibraryUi(), page, getCurrentTab(), getParentId()].join('|');
        const key = `${location}|${container ? getViewSettingsSignature(page) : ''}`;
        // The legacy layout keeps the element and replaces its content.
        const wasRerendered = hasAppended && container && !container.querySelector(APPENDED_SELECTOR);
        if (key === stateKey && container === stateContainer && !wasRerendered) return;

        // React does not know the appended items. With cached data it reuses the container and
        // would leave them between the items of the new sort order or filter.
        if (container && container === stateContainer && location === stateLocation && isModernLibraryUi()) {
            container.querySelectorAll(APPENDED_SELECTOR).forEach((element) => element.remove());
        }

        LOG('Resetting infinite scroll state:', key);
        stateKey = key;
        stateLocation = location;
        stateContainer = container;
        stateGeneration++;
        if (loading) hideLoadingIndicator();
        // startIndex will be calculated dynamically based on existing items
        hasAppended = false;
        hasMore = true;
        totalRecordCount = null;
        alphaRangeKey = '';
        hashBucketCount = null;
        loading = false;
        retryCount = 0;
        isScrollTriggered = false;
        isRequestInProgress = false;
    }

    // Check if the current view supports infinite scroll and its list is present
    function isViewReady() {
        const page = getCurrentPage();
        const container = getContainer();
        
        if (!page) {
            return false;
        }
        
        if (!container) {
            LOG('No active tab container found, waiting...');
            return false;
        }
        
        if (page === 'tv.html' || page === 'tv' || page === 'movies.html' || page === 'movies') {
            return true;
        }
        if (isModernLibraryUi() && (page === 'music' || page === 'mixed')) {
            return true;
        }

        return false;
    }
    
    // Initialize infinite scroll
    async function initialize() {
        if (hasInitialized || isInitializing) {
            return;
        }
        
        LOG('Initializing infinite scroll');
        isInitializing = true;
        hasInitialized = true;
        
        try {
            // Add CSS to hide paging controls
            addInfiniteScrollCSS();
            
            // Wait for ApiClient to be ready
            if (!userId) {
                LOG('Waiting for ApiClient before initialization...');
                await waitForApiClient();
            }
            
            // Wait for cardBuilder to be ready
            await waitForCardBuilder();
            
            syncViewState();
            setupScrollWatcher();
            syncPagingPresentation();
        } finally {
            isInitializing = false;
        }
    }
    
    // Scroll state loading removed - not needed

    function tryInitializeFromView() {
        if (isViewReady()) {
            if (hasInitialized) {
                syncViewState();
                syncPagingPresentation();
                return true;
            }
            initialize().catch(err => ERR('Initialization failed:', err));
            return true;
        }
        return false;
    }

    function armLibraryPageInit() {
        if (isInfiniteScrollEnabled()) syncPagingPresentation();
        if (tryInitializeFromView()) return;
        const utils = window.KefinTweaksUtils;
        if (utils?.pollUntil) {
            utils.pollUntil(() => (tryInitializeFromView() ? true : null), {
                intervalMs: 200,
                timeoutMs: 15000
            });
            return;
        }
        // Fallback brief poll
        let tries = 0;
        const timer = setInterval(() => {
            tries += 1;
            if (tryInitializeFromView() || tries >= 75) clearInterval(timer);
        }, 200);
    }

    function startInfiniteScrollHook() {
        const utils = window.KefinTweaksUtils;
        if (!utils?.onViewPage) {
            setTimeout(startInfiniteScrollHook, 500);
            return;
        }
        utils.onViewPage(() => {
            armLibraryPageInit();
        }, { pages: SUPPORTED_PAGES });
        armLibraryPageInit();
    }

    startInfiniteScrollHook();
    
    // Cleanup function
    function cleanup() {
        window.removeEventListener("scroll", handleScroll);
        window.removeEventListener('local-storage', syncViewState);
        disconnectPagingObserver();
        if (scrollTimeout) {
            clearTimeout(scrollTimeout);
        }
        
        // Remove the CSS that hides paging controls
        const styleElement = document.getElementById('infinite-scroll-paging-hide');
        if (styleElement) {
            styleElement.remove();
            LOG('Removed CSS for paging controls');
        }
        
        // Hide and remove loading indicator
        hideLoadingIndicator();
        
        LOG('Infinite scroll cleanup complete');
    }
    
    // Cleanup on page unload
    window.addEventListener('beforeunload', cleanup);
    
    LOG('Initialized successfully');
})();
