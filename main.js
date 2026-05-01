"use strict";

(function bootstrapViewer() {
  const viewerContainer = document.getElementById("viewer-container");
  const loadingOverlay = document.getElementById("loading-overlay");
  const errorMessage = document.getElementById("error-message");
  const resetCameraButton = document.getElementById("reset-camera-btn");
  const wireframeButton = document.getElementById("toggle-wireframe-btn");
  const inspectButton = document.getElementById("toggle-inspect-btn");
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
  let isInspectEnabled = false;
  const LOD_SLIDER_MAX = 100;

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
      // Full-load mode: disable LOD skipping and push to highest detail.
      tileset.skipLevelOfDetail = false;
      tileset.maximumScreenSpaceError = 1;
      tileset.dynamicScreenSpaceError = false;
      tileset.preferLeaves = true;
      tileset.foveatedScreenSpaceError = false;
      return;
    }

    // Normal mode: keep distance-based LOD behavior and tune quality.
    const normalized = (value - 1) / (LOD_SLIDER_MAX - 1);
    const maxSse = 96;
    const minSse = 2;
    const mappedSse = Math.round(maxSse - normalized * (maxSse - minSse));

    tileset.skipLevelOfDetail = true;
    tileset.dynamicScreenSpaceError = true;
    tileset.preferLeaves = false;
    tileset.foveatedScreenSpaceError = true;
    tileset.maximumScreenSpaceError = mappedSse;
  }

  async function loadTileset() {
    setLoadingVisible(true);
    hideError();

    try {
      tileset = await Cesium.Cesium3DTileset.fromUrl("./tiles/tileset.json");
      viewer.scene.primitives.add(tileset);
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
    resetCameraButton.addEventListener("click", async () => {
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

    inspectButton.addEventListener("click", () => {
      const inspectorElement = document.querySelector(".cesium-cesiumInspector");
      if (!inspectorElement) {
        return;
      }

      isInspectEnabled = !isInspectEnabled;
      inspectorElement.style.display = isInspectEnabled ? "block" : "none";
      inspectButton.textContent = isInspectEnabled ? "Inspect: On" : "Inspect: Off";
    });

    lodSlider.addEventListener("input", () => {
      applyTilesetLoadMode(lodSlider.value);
    });

    lodValue.textContent = formatLodLabel(Number(lodSlider.value), false);
  }

  function initializeViewer() {
    if (!token || token === "YOUR_TOKEN_HERE") {
      showError("Missing Cesium Ion token. Update .env and re-run run.bat.");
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
    viewer.scene.globe.show = false;
    viewer.extend(Cesium.viewerCesium3DTilesInspectorMixin);

    const inspectorElement = document.querySelector(".cesium-cesiumInspector");
    if (inspectorElement) {
      inspectorElement.style.display = "none";
    }

    setupToolbar();
    loadTileset();
  }

  initializeViewer();
})();
