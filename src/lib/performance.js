const FIREFOX_BASED_UA = /(?:Firefox|FxiOS|Waterfox|LibreWolf|PaleMoon|Basilisk|Floorp|Zen)\\//i;

function isFirefoxBasedBrowser() {
  if (typeof navigator === "undefined") return false;
  const userAgentMatch = FIREFOX_BASED_UA.test(navigator.userAgent || "");
  const geckoCssEngine = typeof CSS !== "undefined" &&
    CSS.supports?.("-moz-appearance", "none");
  return Boolean(userAgentMatch || geckoCssEngine);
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
  const limitedHardware = (cores > 0 && cores <= 4) || (memory > 0 && memory <= 4);
  const lowPerformance = firefoxBased || dataConstrained || limitedHardware;
  const highPerformance = !lowPerformance && cores >= 8 && memory >= 8;

  return {
    lowPerformance,
    firefoxBased,
    reason: firefoxBased ? "firefox" : dataConstrained ? "data-saver" : limitedHardware ? "limited-hardware" : "full",
    animateBackdrop: !lowPerformance,
    blurPasses: lowPerformance ? 0 : highPerformance ? 6 : 4,
    lyricsUpdateInterval: lowPerformance ? 250 : highPerformance ? 100 : 150
  };
}

export function applyPerformanceMode() {
  if (typeof document === "undefined") return getDevicePerformanceProfile();
  const profile = getDevicePerformanceProfile();
  const root = document.documentElement;
  root.dataset.glassMode = profile.lowPerformance ? "off" : "on";
  root.dataset.performanceMode = profile.lowPerformance ? "reduced" : "full";
  root.dataset.performanceReason = profile.reason;
  return profile;
}
