const FIREFOX_BASED_UA = /Firefox|FxiOS|Waterfox|LibreWolf|PaleMoon|Basilisk|Floorp|Zen/i;

function hasWebGL2() {
  if (typeof document === "undefined") return true;
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true });
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function isFirefoxBasedBrowser() {
  if (typeof navigator === "undefined") return false;
  return FIREFOX_BASED_UA.test(navigator.userAgent || "");
}

export function getDevicePerformanceProfile() {
  if (typeof navigator === "undefined") {
    return {
      lowPerformance: false,
      firefoxBased: false,
      reason: "default",
      animateBackdrop: true,
      blurPasses: 4,
      lyricsUpdateInterval: 150
    };
  }

  const cores = Number(navigator.hardwareConcurrency) || 0;
  const memory = Number(navigator.deviceMemory) || 0;
  const connection = navigator.connection;
  const dataConstrained = Boolean(connection?.saveData) ||
    /^(slow-2g|2g|3g)$/.test(connection?.effectiveType || "");
  const firefoxBased = isFirefoxBasedBrowser();

  // Missing hardware information is unknown, not evidence of a weak device.
  // Only disable the GPU glass renderer for clearly entry-level hardware.
  const limitedHardware = (cores > 0 && cores <= 2) || (memory > 0 && memory <= 2);
  const webglUnavailable = !hasWebGL2();
  const lowPerformance = limitedHardware;
  const glassDisabled = limitedHardware || webglUnavailable;
  const highPerformance = !lowPerformance && cores >= 8 && memory >= 8;

  return {
    lowPerformance,
    glassDisabled,
    firefoxBased,
    reason: webglUnavailable ? "webgl-unavailable" : limitedHardware ? "limited-hardware" : dataConstrained ? "data-saver" : "full",
    animateBackdrop: !lowPerformance && !dataConstrained,
    blurPasses: lowPerformance || dataConstrained ? 0 : highPerformance ? 6 : 4,
    lyricsUpdateInterval: lowPerformance ? 250 : highPerformance ? 100 : 150
  };
}

export function applyPerformanceMode() {
  if (typeof document === "undefined") return getDevicePerformanceProfile();
  const profile = getDevicePerformanceProfile();
  const root = document.documentElement;
  root.dataset.glassMode = profile.glassDisabled ? "off" : "on";
  root.dataset.performanceMode = profile.lowPerformance ? "reduced" : "full";
  root.dataset.performanceReason = profile.reason;
  return profile;
}
