// FIXED: track whether appVersion anticache search param has been applied to the resolver once.
// LibLoader is not a singleton—a fresh instance is created per asset group—so module-level state
// prevents re-setting the same param value. This is clearer than tracking on the resolver itself.
let _searchParamsApplied = false;

// ADDED: once per game — whether the browser decodes AVIF / WebP (a promise until answered, then
// true / false) and the bin/uber.json bundle (a promise once requested). LibLoader is created per asset group.
let _avifSupported = null;
let _webpSupported = null;
let _uberJson = null;

/**
 * ADDED: asks PIXI's detector whether the browser decodes an opt-in image format (bin/ only, `?<param>=0` turns it
 * off for a session)
 * @param {Boolean} optedIn - the Urso.config flag of the format
 * @param {String} param - GET param that turns it off
 * @param {Object} detector - PIXI.detectAvif / PIXI.detectWebp
 * @returns {Promise<Boolean>}
 */
function askFormatSupport(optedIn, param, detector) {
    const enabled = optedIn && Urso.config.useBinPath
        && Urso.helper?.parseGetParams?.()[param] !== '0'
        && detector;

    return enabled
        ? Promise.resolve().then(() => detector.test()).catch(() => false)
        : Promise.resolve(false);
}

/**
 * ADDED: with WebP on, an atlas image under bin/images/ loads as the .webp twin of its .png (same folder, same name);
 * the atlas json stays one for both. Runs on the parsed json before PIXI's spritesheet parser reads meta.image.
 * @returns {Object} PIXI load parser extension
 */
function createWebpAtlasImageParser() {
    return {
        extension: {
            type: PIXI.ExtensionType.LoadParser,
            priority: PIXI.LoaderParserPriority.High,
            name: 'ursoWebpAtlasImage',
        },
        name: 'ursoWebpAtlasImage',
        testParse: async (asset, resolvedAsset) => !!asset?.frames
            && /\.png$/i.test(asset.meta?.image || '')
            && (resolvedAsset?.src || '').includes('/bin/images/'),
        parse: async (asset) => ({ ...asset, meta: { ...asset.meta, image: asset.meta.image.replace(/\.png$/i, '.webp') } }),
    };
}

// ADDED: collapse the doubled slashes a gamePath with a trailing slash glued to '/bin/...' produced
// (`v0.1.0//bin/...`): a local server serves it, a CDN on S3 answers 403 AccessDenied. A protocol's '//' is kept.
const collapseSlashes = (path) => path.replace(/([^:/])\/{2,}/g, '$1/');

// ADDED: a json of bin/uber.json for a path under bin/; given away once — the PIXI loaders keep (and may change)
// what they get. An atlas under avif/ is its PNG / JPEG twin with the image's extension changed.
function takeFromUber(files, key) {
    const twin = key.match(/^(.*\/)avif\/([^/]+)$/);
    const from = twin && !files[key] ? twin[1] + twin[2] : key;
    const json = files[from];

    if (!json)
        return null;

    delete files[from];

    if (from === key)
        return json;

    return { ...json, meta: { ...json.meta, image: json.meta.image.replace(/\.\w+$/, '.avif') } };
}

class LibLoader {
    constructor() {
        this.RELOAD_DELAY = 250;
        // FIXED: _onError previously retried forever every RELOAD_DELAY ms. A permanently missing asset
        // (404, bad path) turned into an endless reload loop that re-downloaded on every tick.
        this.MAX_RELOAD_ATTEMPTS = 3;
        this._reloadAttempts = 0;
        this._isRunning = false;
        this._iterationNumber = 0;
        this._assetsQuery = [];
        this._onLoadUpdate = () => { };
        this._loader = null;
        this._completeCallback = () => { };

        this._onError = this._onError.bind(this);
    };

    isRunning() {
        return this._isRunning;
    };

    /**
     * 
     * @param {Object} asset - {type: 1, key: "somekey", path: "somepath"}
     */
    addAsset(asset) {
        this._assetsQuery.push(asset);
    }

    /**
     * gets part of loading path
     */
    _getLoadPath(asset) {
        const { path } = asset;

        if (path.indexOf('http') === 0) { //if absolute path - just return
            return path;
        }

        if (!Urso.config.useBinPath) {
            return collapseSlashes(`${this._getGamePath()}assets/${path}`);
        }

        const quality = Urso.getInstance('Modules.Assets.Service').getQuality();
        const splitted = path.split('/');

        const fileIndex = splitted.length - 1;
        const isPngImage = splitted[0] === 'images'
            && asset.type === Urso.types.assets.IMAGE
            && /\.png$/i.test(splitted[fileIndex]);

        if (splitted[0] === 'images')
            splitted.splice(1, 0, quality);

        // ADDED: the best format the browser decodes, AVIF -> WebP -> PNG.
        // AVIF: an atlas, or a .png image as <name>.avif, from images/<quality>/avif/
        if (_avifSupported === true && (asset.type === Urso.types.assets.ATLAS || isPngImage)) {
            const fileName = splitted.pop();
            splitted.push('avif', isPngImage ? fileName.replace(/\.png$/i, '.avif') : fileName);
        } else if (_webpSupported === true && isPngImage) {
            // WebP: a .png image as its .webp twin next to it (atlas images: createWebpAtlasImageParser)
            splitted.push(splitted.pop().replace(/\.png$/i, '.webp'));
        }

        return this._getBinPath(splitted.join('/'));
    };

    /**
     * ADDED: the resolution a single image is loaded with. Under bin/, an image in images/ is fetched from
     * images/<quality>/, which the asset build scales down by that quality's factor (@urso/tools ImageAsset), and
     * nothing in the file says so. Without the factor as its resolution such a texture draws at the scaled pixel
     * size: a medium (0.5) picture comes out at half its design size. Atlases are not affected — the packer writes
     * the factor into meta.scale and the PIXI spritesheet parser applies it — and spine textures are copied unscaled.
     * @param {Object} asset
     * @returns {Number}
     */
    _getResolution(asset) {
        const isQualityScaledImage = Urso.config.useBinPath
            && asset.type === Urso.types.assets.IMAGE
            && asset.path.indexOf('http') !== 0
            && asset.path.split('/')[0] === 'images';

        if (!isQualityScaledImage)
            return 1;

        return Urso.getInstance('Modules.Assets.Service').getCurrentResolution();
    }

    /**
     * ADDED: the PIXI.Assets entry of an asset; `data` carries the texture resolution when it is not 1
     * @param {Object} asset
     * @returns {Object}
     */
    _getLoadEntry(asset) {
        const loadEntry = { alias: asset.key, src: this._getLoadPath(asset) };
        const resolution = this._getResolution(asset);

        if (resolution !== 1)
            loadEntry.data = { resolution };

        // FIXED: PIXI 8 has no parser for .html and failed the whole batch; an HTML asset loads as text
        if (asset.type === Urso.types.assets.HTML)
            loadEntry.parser = 'text';

        return loadEntry;
    }

    /**
     * ADDED: Urso.config.gamePath with a trailing slash. A wrapper may set it without one, and assets/ paths are
     * glued straight to it (`v0.1.0assets/...`). An empty gamePath stays empty.
     * @returns {String}
     */
    _getGamePath() {
        const gamePath = Urso.config.gamePath || '';
        return (gamePath && !gamePath.endsWith('/')) ? `${gamePath}/` : gamePath;
    }

    /**
     * ADDED: a path under bin/. With an empty gamePath it stays root-relative ('/bin/...'), as before.
     * @param {String} path - path inside bin/
     * @returns {String}
     */
    _getBinPath(path) {
        return collapseSlashes(`${Urso.config.gamePath || ''}/bin/${path}`);
    }

    /**
     * ADDED: opt-in AVIF atlases and .png images (Urso.config.useAvifAtlases, bin/ only, `?avif=0` turns it
     * off for a session), the first choice of AVIF -> WebP -> PNG. Asks PIXI's own detector once per game.
     * @returns {Promise<Boolean>}
     */
    async _detectAvif() {
        if (_avifSupported === null)
            _avifSupported = askFormatSupport(Urso.config.useAvifAtlases, 'avif', PIXI.detectAvif);

        if (_avifSupported instanceof Promise)
            _avifSupported = !!(await _avifSupported);

        return _avifSupported;
    }

    /**
     * ADDED: opt-in WebP images (Urso.config.useWebp, bin/ only, `?webp=0` turns it off for a session): a .png
     * image or atlas image under bin/images/ loads as its .webp twin, the second choice of AVIF -> WebP -> PNG
     * (asked only where AVIF is not decoded). Asks PIXI's own detector once per game and registers the atlas image
     * parser once.
     * @returns {Promise<Boolean>}
     */
    async _detectWebp() {
        if (_webpSupported === null) {
            _webpSupported = askFormatSupport(Urso.config.useWebp, 'webp', PIXI.detectWebp)
                .then((supported) => {
                    if (supported)
                        PIXI.extensions.add(createWebpAtlasImageParser());

                    return supported;
                });
        }

        if (_webpSupported instanceof Promise)
            _webpSupported = !!(await _webpSupported);

        return _webpSupported;
    }

    /**
     * ADDED: opt-in bundle of every json of bin/ in one file, bin/uber.json
     * (Urso.config.useUberJson, bin/ only, `?uber=0` turns it off for a session). It is fetched once, before the
     * first assets, and PIXI's fetch answers a json found there without a request (the atlas and skeleton loaders
     * read their json through it). A json not in it, or no uber.json at all, loads as before.
     * Layers may wrap this method (e.g. to count the file in a load progress).
     * @param {String} url
     * @returns {Promise}
     */
    _loadUberJson(url) {
        const href = new URL(url, location.href).href;

        return fetch(href)
            .then(r => (r.ok ? r.json() : Promise.reject(new Error(`${r.status} ${href}`))))
            .then(files => {
                const prefix = href.slice(0, href.lastIndexOf('/') + 1);
                const adapter = PIXI.DOMAdapter.get();

                PIXI.DOMAdapter.set({
                    ...adapter,
                    fetch: (u, options) => {
                        const abs = new URL(u, location.href).href.split('?')[0];
                        const key = abs.startsWith(prefix) && abs.slice(prefix.length);
                        const json = key && takeFromUber(files, key);

                        if (!json)
                            return adapter.fetch(u, options);

                        return Promise.resolve({ ok: true, status: 200, statusText: 'OK', json: async () => json });
                    },
                });
            })
            .catch(e => Urso.logger.warn('LibLoader: no bin/uber.json, one request per json', e));
    }

    /**
     * ADDED: AVIF / WebP detection and bin/uber.json before the first load; all opt-in, no-ops by default.
     * WebP is asked only where AVIF is not decoded: AVIF -> WebP -> PNG.
     */
    async _prepareBinBundles() {
        if (!(await this._detectAvif()))
            await this._detectWebp();

        const useUber = Urso.config.useUberJson && Urso.config.useBinPath
            && Urso.helper?.parseGetParams?.()['uber'] !== '0';

        if (!_uberJson && useUber && this._assetsQuery.length)
            _uberJson = this._loadUberJson(this._getBinPath('uber.json'));

        if (_uberJson)
            await _uberJson;
    }

    /**
     * store loaded asset in cache
     */
    _storeAsset(asset, resource) {
        if (resource.error) {
            return Urso.logger.warn('LibLoader error: ', resource.error, asset);
        }
    
        switch (asset.type) {
            case Urso.types.assets.ATLAS:
                Urso.cache.addAtlas(asset.key, resource);
                break;
            case Urso.types.assets.BITMAPFONT:
                Urso.cache.addBitmapFont(asset.key, resource);
                break;
            case Urso.types.assets.CONTAINER:
                Urso.cache.addContainer(asset.key, resource);
                break;
            case Urso.types.assets.FONT:
            case Urso.types.assets.HTML:
                Urso.cache.addFile(asset.key, resource);
                break;
            case Urso.types.assets.IMAGE:
                Urso.cache.addTexture(asset.key, resource);
                break;
            case Urso.types.assets.JSON:
                Urso.cache.addJson(asset.key, resource);
                break;
            case Urso.types.assets.JSONATLAS:
                Urso.cache.addJsonAtlas(asset.key, resource);
                break;
            case Urso.types.assets.SOUND:
                Urso.cache.addSound(asset.key, resource);
                break;
            case Urso.types.assets.SPINE:
                Urso.cache.addSpine(asset.key, resource);
                break;
            case Urso.types.assets.SPINEATLAS:
                Urso.cache.addSpineAtlas(asset.key, resource);
                break;
            default:
                break;
        }
    }

    /**
     * setup onload callback
     * @param {Function} onLoad
     */
    setOnLoadUpdate(onLoadUpdate) {
        if (onLoadUpdate)
            this._onLoadUpdate = onLoadUpdate;
    }

    /**
     * start loading assets from assets query
     * @param {Function} callback
     */
    async start(callback) {
        if (this._isRunning)
            return false;

        if (this._assetsQuery.length === 0) {
            return await callback();
        }

        this._isRunning = true;

        // ADDED: AVIF / WebP detection and bin/uber.json, all opt-in
        await this._prepareBinBundles();
        this._lastLoadFailed = false;
        this._iterationNumber++;
        const currentIteration = this._iterationNumber;
        this._completeCallback = callback;
        this._loader = PIXI.Assets // new PIXI.Loader();
        const appVersion = Urso.config.appVersion;

        if (appVersion && !_searchParamsApplied) {
            // FIXED: Pixi v7 had PIXI.Loader.defaultQueryString. Pixi v8 uses resolver.setDefaultSearchParams to add
            // anticache query params to all resolved URLs. Apply once per game lifetime to bust cache on version bump.
            PIXI.Assets.resolver.setDefaultSearchParams({ appVersion });
            _searchParamsApplied = true;
        }

        // FIXED: replaced per-asset async map with batch loading to support progress tracking and proper error handling
        try {
            // Collect assets that must be loaded from network and track those from JSONATLAS
            const assetsToLoad = [];

            for (const asset of this._assetsQuery) {
                // TODO: check to load
                let params = asset.params || false; // TODO: Set params field in base mode

                if (asset.type === Urso.types.assets.JSON || asset.type === Urso.types.assets.ATLAS) { // check json in JSONATLAS
                    const jsonData = this._getJsonDataFromJsonAtlases(asset.key);

                    if (jsonData) {
                        switch (asset.type) {
                            case Urso.types.assets.JSON:
                                Urso.cache.addJson(asset.key, jsonData); // FIXED: unwrap { data: jsonData } envelope — normal load path stores unwrapped shape, so both paths must match
                                break;
                            case Urso.types.assets.ATLAS:
                                //FIXME
                                // this._loader.add(asset.key, jsonData, params, (resource) => this._storeAsset(asset, resource));
                                // REMOVED: replaced silent skip with error log — ATLAS sourced from JSONATLAS is not currently supported
                                Urso.logger.error(`LibLoader: ATLAS asset "${asset.key}" sourced from a JSONATLAS is not currently supported. The atlas will not be available. Objects referencing its frames will fail with "no image with key" errors. To use this atlas, load it from its own file path instead.`);
                                break;
                        }

                        continue;
                    }
                }

                // REMOVED: the commented-out noAtlas spine block — it handed pixi-spine the global atlas as load
                // metadata; the spine-pixi-v8 loader takes none, the atlas is applied at object creation instead

                // FIXED: collect assets for batch load instead of individual per-asset loads
                assetsToLoad.push({
                    asset,
                    loadEntry: this._getLoadEntry(asset)
                });
            }

            // Load all assets from network in a single batch with progress tracking
            // FIXED: use PIXI.Assets.load batch form with progress callback that converts 0-1 to 0-100 scale
            if (assetsToLoad.length > 0) {
                const loadAliases = assetsToLoad.map(entry => entry.loadEntry.alias);

                // First add all assets to the resolver.
                // FIXED: skip aliases the resolver already holds — re-adding warns
                // "[Resolver] already has key: X overwriting" for every asset on a retry.
                const assetsToAdd = assetsToLoad
                    .map(entry => entry.loadEntry)
                    .filter(entry => !PIXI.Assets.resolver.hasKey(entry.alias));

                if (assetsToAdd.length > 0)
                    PIXI.Assets.add(assetsToAdd);

                // Then load with progress callback
                const loadedResources = await PIXI.Assets.load(loadAliases, (progress) => {
                    // FIXED: scale progress from 0-1 to 0-100 as consumers expect
                    this._onLoadUpdate({ progress: progress * 100 });
                });

                // Store each loaded asset
                for (const { asset, loadEntry } of assetsToLoad) {
                    const resource = loadedResources[loadEntry.alias];
                    this._storeAsset(asset, resource);
                }
            }

            // FIXED: reset loader state on success path — required for reusable loader instances
            this._onLoadUpdate({ progress: 100 });
            this._assetsQuery = [];
            this._isRunning = false;
            this._reloadAttempts = 0;
        } catch (error) {
            // FIXED: wrap the load in try/catch and route to _onError, which schedules a retry — without
            // this, a single failed asset left the engine stuck on the loading screen forever.
            this._onError(error);
            return; // Do not call callback on error path — the retry calls it via _completeCallback
        }

        // FIXED: callback() runs OUTSIDE the try. Inside it, any exception thrown by game code in the
        // completion handler (scene build, component create) would be caught as if it were an asset-load
        // failure and trigger a full reload loop of assets that had actually loaded fine.
        await callback();
    };

    _getJsonDataFromJsonAtlases(key) {
        const jsonAtlases = Urso.cache.getJsonAtlases();

        for (let jsonAtlasKey in jsonAtlases) {
            if (jsonAtlases[jsonAtlasKey].data.hasOwnProperty(key)) {
                return jsonAtlases[jsonAtlasKey].data[key];
            }
        }

        return null;
    }


    _onError(error) {
        Urso.logger.warn('LibLoader file load error: ', error);

        // FIXED: this used to call PIXI.Assets.reset(), which wipes the resolver, the loader, the WHOLE
        // global asset cache and the initialised flag — destroying textures belonging to the currently
        // displayed scene and to previously loaded lazy groups, while Urso.cache kept dangling references
        // to them. It was harmless only while _onError was unreachable dead code. A failed batch must not
        // discard unrelated assets: _assetsQuery is still intact here, so the retry re-runs just this batch.
        this._isRunning = false;
        this._lastLoadFailed = true;
        this._reloadAttempts++;

        if (this._reloadAttempts > this.MAX_RELOAD_ATTEMPTS) {
            Urso.logger.error(
                `LibLoader giving up after ${this.MAX_RELOAD_ATTEMPTS} failed attempts. Continuing without these assets:`,
                this._assetsQuery.map(asset => asset.key)
            );

            const callback = this._completeCallback;
            this._reloadAttempts = 0;
            this._assetsQuery = [];

            // Proceed rather than hang. Objects referencing the missing assets will log their own
            // "no asset with key" errors, which is far easier to diagnose than a frozen loading screen.
            callback();
            return;
        }

        Urso.logger.warn(`LibLoader all assets RELOAD (attempt ${this._reloadAttempts}/${this.MAX_RELOAD_ATTEMPTS})...`);
        this._resizeTimeoutId = Urso.setTimeout(() => this.start(this._completeCallback), this.RELOAD_DELAY);
    }

};

export default LibLoader;
