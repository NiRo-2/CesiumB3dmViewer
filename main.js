"use strict";

(function bootstrapViewer() {
  const viewerContainer = document.getElementById("viewer-container");
  const loadingOverlay = document.getElementById("loading-overlay");
  const errorMessage = document.getElementById("error-message");
  const homeButton = document.getElementById("home-btn");
  const wireframeButton = document.getElementById("toggle-wireframe-btn");
  const mapStyleSelect = document.getElementById("map-style-select");
  const heightOffsetInput = document.getElementById("height-offset-input");
  const applyHeightButton = document.getElementById("apply-height-btn");
  const autoClampButton = document.getElementById("auto-clamp-btn");
  const lodSlider = document.getElementById("lod-slider");
  const lodValue = document.getElementById("lod-value");

  const infoGeometricError = document.getElementById("info-geometric-error");
  const infoAssetVersion = document.getElementById("info-asset-version");
  const infoTileCount = document.getElementById("info-tile-count");

  const appConfig = window.APP_CONFIG || {};
  const token = (appConfig.CESIUM_ION_TOKEN || "").trim();

  let viewer = null;
  let tileset = null;
  let isWireframeEnabled = false;
  const LOD_SLIDER_MAX = 100;

  /**
   * Max-slider mode: high detail without OOM.
   * SSE 0 loads finest tiles for the whole view and blows GPU/RAM; ~2–4 stays sharp for typical zoom.
   * Tight cache + no hidden preload + no sibling prefetch lowers peak memory.
   */
  const FULL_QUALITY_TILESET_OPTIONS = {
    maximumScreenSpaceError: 2,
    skipLevelOfDetail: false,
    immediatelyLoadDesiredLevelOfDetail: true,
    dynamicScreenSpaceError: false,
    preferLeaves: false,
    foveatedScreenSpaceError: false,
    cullRequestsWhileMoving: false,
    progressiveResolutionHeightFraction: 0,
    preloadWhenHidden: false,
    preloadFlightDestinations: true,
    loadSiblings: false,
    cullWithChildrenBounds: false,
    maximumMemoryUsage: 512,
  };

  let baseTilesetMatrix = null;
  let baseTilesetCenter = null;

  function setLoadingVisible(isVisible) {
    loadingOverlay.classList.toggle("hidden", !isVisible);
  }

  function showError(message) {
    errorMessage.textContent = message;
    errorMessage.classList.remove("hidden");
  }

  function hideError() {
    errorMessage.classList.add("hidden");
    errorMessage.textContent = "";
  }

  function updateTilesetInfo(loadedTileset) {
    infoGeometricError.textContent = String(loadedTileset.geometricError ?? "N/A");
    infoAssetVersion.textContent = loadedTileset.asset?.version || "N/A";
    infoTileCount.textContent = String(loadedTileset.statistics?.numberOfTilesTotal ?? "N/A");
  }

  function formatLodLabel(value, isFullLoad) {
    if (isFullLoad) {
      return "MAX (Full Load)";
    }

    if (value <= 33) {
      return `${value} (Performance)`;
    }

    if (value <= 66) {
      return `${value} (Balanced)`;
    }

    return `${value} (High Detail)`;
  }

  function applyTilesetLoadMode(sliderValue) {
    if (!tileset) {
      return;
    }

    const value = Number(sliderValue);
    const isFullLoadMode = value >= LOD_SLIDER_MAX;
    lodValue.textContent = formatLodLabel(value, isFullLoadMode);

    if (isFullLoadMode) {
      Object.assign(tileset, FULL_QUALITY_TILESET_OPTIONS);
      return;
    }

    // Normal mode: keep distance-based LOD behavior and tune quality.
    const normalized = (value - 1) / (LOD_SLIDER_MAX - 1);
    const maxSse = 96;
    const minSse = 2;
    const mappedSse = Math.round(maxSse - normalized * (maxSse - minSse));

    tileset.skipLevelOfDetail = true;
    tileset.immediatelyLoadDesiredLevelOfDetail = false;
    tileset.dynamicScreenSpaceError = true;
    tileset.preferLeaves = false;
    tileset.foveatedScreenSpaceError = true;
    tileset.cullRequestsWhileMoving = true;
    tileset.progressiveResolutionHeightFraction = 0.3;
    tileset.preloadWhenHidden = false;
    tileset.preloadFlightDestinations = true;
    tileset.loadSiblings = false;
    tileset.cullWithChildrenBounds = true;
    tileset.maximumMemoryUsage = 512;
    tileset.maximumScreenSpaceError = mappedSse;
  }

  async function setBasemap(style) {
    if (!viewer) {
      return;
    }

    let imageryProvider = null;

    try {
      if (style === "ion") {
        imageryProvider = await Cesium.createWorldImageryAsync();
        viewer.scene.globe.show = true;
      } else if (style === "osm") {
        imageryProvider = new Cesium.OpenStreetMapImageryProvider({
          url: "https://tile.openstreetmap.org/",
        });
        viewer.scene.globe.show = true;
      } else if (style === "arcgis") {
        imageryProvider = await Cesium.ArcGisMapServerImageryProvider.fromUrl(
          "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer"
        );
        viewer.scene.globe.show = true;
      } else if (style === "none") {
        viewer.imageryLayers.removeAll();
        viewer.scene.globe.show = false;
        return;
      }

      if (imageryProvider) {
        viewer.imageryLayers.removeAll();
        viewer.imageryLayers.addImageryProvider(imageryProvider);
      }
    } catch (error) {
      console.error(error);
      showError("Failed to switch map style. Please try another basemap option.");
    }
  }

  function applyHeightOffset(offsetMeters) {
    if (!tileset || !baseTilesetMatrix || !baseTilesetCenter) {
      return;
    }

    const surface = Cesium.Cartesian3.fromRadians(
      baseTilesetCenter.longitude,
      baseTilesetCenter.latitude,
      baseTilesetCenter.height
    );
    const offsetPosition = Cesium.Cartesian3.fromRadians(
      baseTilesetCenter.longitude,
      baseTilesetCenter.latitude,
      baseTilesetCenter.height + offsetMeters
    );
    const translation = Cesium.Cartesian3.subtract(
      offsetPosition,
      surface,
      new Cesium.Cartesian3()
    );

    const translationMatrix = Cesium.Matrix4.fromTranslation(translation);
    tileset.modelMatrix = Cesium.Matrix4.multiply(
      translationMatrix,
      baseTilesetMatrix,
      new Cesium.Matrix4()
    );
  }

  async function computeAutoClampOffsetMeters() {
    if (!tileset || !baseTilesetCenter) {
      return 0;
    }

    // Align model center height to sampled terrain as a stable default clamp heuristic.
    let terrainHeight = 0;

    try {
      const cartographic = new Cesium.Cartographic(baseTilesetCenter.longitude, baseTilesetCenter.latitude);
      const sampled = await Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, [cartographic]);
      if (sampled && Number.isFinite(sampled[0].height)) {
        terrainHeight = sampled[0].height;
      }
    } catch (error) {
      console.warn("Terrain sampling failed for auto clamp, using ellipsoid height.", error);
    }

    return baseTilesetCenter.height - terrainHeight;
  }

  async function loadTileset() {
    setLoadingVisible(true);
    hideError();

    try {
      tileset = await Cesium.Cesium3DTileset.fromUrl("./tiles/tileset.json", FULL_QUALITY_TILESET_OPTIONS);
      viewer.scene.primitives.add(tileset);
      baseTilesetMatrix = Cesium.Matrix4.clone(tileset.modelMatrix, new Cesium.Matrix4());
      baseTilesetCenter = Cesium.Cartographic.fromCartesian(tileset.boundingSphere.center);
      applyTilesetLoadMode(lodSlider.value);
      await viewer.flyTo(tileset);
      updateTilesetInfo(tileset);
    } catch (error) {
      console.error(error);
      showError(
        "Failed to load tileset. Verify your Cesium Ion token in .env and make sure tiles/tileset.json is valid."
      );
    } finally {
      setLoadingVisible(false);
    }
  }

  function setupToolbar() {
    homeButton.addEventListener("click", async () => {
      if (!tileset) {
        return;
      }

      try {
        await viewer.flyTo(tileset);
      } catch (error) {
        console.error(error);
      }
    });

    wireframeButton.addEventListener("click", () => {
      if (!tileset) {
        return;
      }

      isWireframeEnabled = !isWireframeEnabled;
      tileset.debugWireframe = isWireframeEnabled;
      wireframeButton.textContent = isWireframeEnabled ? "Wireframe: On" : "Wireframe: Off";
    });

    lodSlider.addEventListener("input", () => {
      applyTilesetLoadMode(lodSlider.value);
    });

    mapStyleSelect.addEventListener("change", () => {
      setBasemap(mapStyleSelect.value);
    });

    applyHeightButton.addEventListener("click", () => {
      const offsetValue = Number(heightOffsetInput.value);
      if (!Number.isFinite(offsetValue)) {
        showError("Height offset must be a valid number.");
        return;
      }

      hideError();
      applyHeightOffset(offsetValue);
    });

    autoClampButton.addEventListener("click", async () => {
      if (!tileset) {
        return;
      }

      const autoOffset = Math.round(await computeAutoClampOffsetMeters());
      heightOffsetInput.value = String(autoOffset);
      hideError();
      applyHeightOffset(autoOffset);
    });

    const initialLod = Number(lodSlider.value);
    lodValue.textContent = formatLodLabel(initialLod, initialLod >= LOD_SLIDER_MAX);
  }

  function initializeViewer() {
    if (!token || token === "YOUR_TOKEN_HERE") {
      showError("Missing Cesium Ion token. Update .env, then run run.bat so config.js is regenerated.");
      return;
    }

    Cesium.Ion.defaultAccessToken = token;

    viewer = new Cesium.Viewer(viewerContainer, {
      animation: false,
      timeline: false,
      geocoder: false,
      homeButton: false,
      sceneModePicker: false,
      baseLayerPicker: false,
      navigationHelpButton: false,
      fullscreenButton: false,
    });

    viewer.scene.backgroundColor = Cesium.Color.BLACK;
    viewer.scene.globe.show = true;
    // Prevent visual "sliding" over terrain when orbiting the camera.
    viewer.scene.globe.depthTestAgainstTerrain = true;
    setBasemap(mapStyleSelect.value);

    Cesium.createWorldTerrainAsync()
      .then((terrainProvider) => {
        viewer.terrainProvider = terrainProvider;
      })
      .catch((error) => {
        console.warn("Failed to load world terrain provider.", error);
      });

    setupToolbar();
    loadTileset();
  }

  initializeViewer();
})();
