import ModulesAssetsBaseModel from './../baseModel';

class ModulesAssetsModelsSpine extends ModulesAssetsBaseModel {
    constructor(params) {
        super(params);

        this.type = Urso.types.assets.SPINE;
    }

    setupParams(params) {
        super.setupParams(params);

        this.key = Urso.helper.recursiveGet('key', params, false);
        // noAtlas: the skeleton ships no .atlas / page images of its own, its regions are frames of the game's
        // atlases. The engine loads and builds it like any skeleton (regions always come from the global atlas);
        // the flag is read by the asset build (@urso/tools SpineAsset), which then copies only the json.
        this.noAtlas = Urso.helper.recursiveGet('noAtlas', params, false);
    }
}

export default ModulesAssetsModelsSpine;