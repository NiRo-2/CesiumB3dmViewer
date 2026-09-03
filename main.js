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
  let cachedTilesetMinCartographic = null;

  const IDENTITY_MATRIX_4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

  function multiplyMatrix4ColumnMajor(a, b) {
    const result = new Array(16).fill(0);
    for (let col = 0; col < 4; col += 1) {
      for (let row = 0; row < 4; row += 1) {
        result[col * 4 + row] =
          a[row] * b[col * 4] +
          a[4 + row] * b[col * 4 + 1] +
          a[8 + row] * b[col * 4 + 2] +
          a[12 + row] * b[col * 4 + 3];
      }
    }
    return result;
  }

  function transformPointColumnMajor(matrix, x, y, z) {
    return [
      matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
      matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
      matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
    ];
  }

  function considerLocalBoxMinHeight(box, transform, best) {
    const centerX = box[0];
    const centerY = box[1];
    const centerZ = box[2];
    // Nested tilesets use local coordinates; skip loose ECEF aggregate boxes.
    if (Math.hypot(centerX, centerY, centerZ) >= 1e5) {
      return;
    }

    const axisX = [box[3], box[4], box[5]];
    const axisY = [box[6], box[7], box[8]];
    const axisZ = [box[9], box[10], box[11]];

    for (const signX of [-1, 1]) {
      for (const signY of [-1, 1]) {
        for (const signZ of [-1, 1]) {
          const localX = centerX + signX * axisX[0] + signY * axisY[0] + signZ * axisZ[0];
          const localY = centerY + signX * axisX[1] + signY * axisY[1] + signZ * axisZ[1];
          const localZ = centerZ + signX * axisX[2] + signY * axisY[2] + signZ * axisZ[2];
          const [worldX, worldY, worldZ] = transformPointColumnMajor(transform, localX, localY, localZ);
          const cartographic = Cesium.Cartographic.fromCartesian(
            new Cesium.Cartesian3(worldX, worldY, worldZ)
          );
          if (cartographic.height < best.height) {
            best.height = cartographic.height;
            best.longitude = cartographic.longitude;
            best.latitude = cartographic.latitude;
          }
        }
      }
    }
  }

  async function findTilesetMinCartographic(tilesetUrl) {
    const best = { height: Number.POSITIVE_INFINITY, longitude: 0, latitude: 0 };

    async function walkTilesetJson(url, parentTransform) {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Failed to fetch tileset JSON: ${url}`);
      }

      const tilesetJson = await response.json();
      const baseUrl = new URL(url, window.location.href);

      async function walkNode(node, transform) {
        const nodeTransform = Array.isArray(node.transform)
          ? multiplyMatrix4ColumnMajor(transform, node.transform)
          : transform;

        if (node.boundingVolume && Array.isArray(node.boundingVolume.box)) {
          considerLocalBoxMinHeight(node.boundingVolume.box, nodeTransform, best);
        }

        if (Array.isArray(node.children)) {
          for (const child of node.children) {
            await walkNode(child, nodeTransform);
          }
        }

        const contentUri = node.content && (node.content.uri || node.content.url);
        if (contentUri && /tileset[^/]*\.json$/i.test(contentUri)) {
          const childUrl = new URL(contentUri, baseUrl).toString();
          await walkTilesetJson(childUrl, nodeTransform);
        }
      }

      if (tilesetJson.root) {
        await walkNode(tilesetJson.root, parentTransform);
      }
    }

    await walkTilesetJson(tilesetUrl, IDENTITY_MATRIX_4.slice());

    if (!Number.isFinite(best.height)) {
      return null;
    }

    return best;
  }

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
    if (!tileset) {
      return 0;
    }

    // Raise so the lowest mesh bound sits on terrain — nothing goes under ground.
    if (!cachedTilesetMinCartographic) {
      try {
        cachedTilesetMinCartographic = await findTilesetMinCartographic("./tiles/tileset.json");
      } catch (error) {
        console.warn("Failed to resolve tileset minimum height for auto clamp.", error);
      }
    }

    const minCartographic = cachedTilesetMinCartographic;
    if (!minCartographic || !Number.isFinite(minCartographic.height)) {
      if (!baseTilesetCenter) {
        return 0;
      }
      // Fallback: center-align if min-bound walk fails.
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
      return terrainHeight - baseTilesetCenter.height;
    }

    let terrainHeight = 0;
    try {
      const cartographic = new Cesium.Cartographic(minCartographic.longitude, minCartographic.latitude);
      const sampled = await Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, [cartographic]);
      if (sampled && Number.isFinite(sampled[0].height)) {
        terrainHeight = sampled[0].height;
      }
    } catch (error) {
      console.warn("Terrain sampling failed for auto clamp, using ellipsoid height.", error);
    }

    return terrainHeight - minCartographic.height;
  }

  async function loadTileset() {
    setLoadingVisible(true);
    hideError();

    try {
      tileset = await Cesium.Cesium3DTileset.fromUrl("./tiles/tileset.json", FULL_QUALITY_TILESET_OPTIONS);
      viewer.scene.primitives.add(tileset);
      baseTilesetMatrix = Cesium.Matrix4.clone(tileset.modelMatrix, new Cesium.Matrix4());
      baseTilesetCenter = Cesium.Cartographic.fromCartesian(tileset.boundingSphere.center);
      cachedTilesetMinCartographic = null;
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

      const autoOffset = Math.round((await computeAutoClampOffsetMeters()) * 10) / 10;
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
