/**
 * Shared helpers for loading native bridge bundles on demand (window.NextTrainScripts).
 */
(function (global) {
  function waitForCapacitor(maxMs = 5000) {
    return new Promise((resolve) => {
      if (global.Capacitor) {
        resolve();
        return;
      }

      const started = Date.now();
      const timer = setInterval(() => {
        if (global.Capacitor || Date.now() - started >= maxMs) {
          clearInterval(timer);
          resolve();
        }
      }, 50);
    });
  }

  function loadScriptOnce(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[data-dynamic-src="${src}"]`);
      if (existing) {
        if (existing.dataset.loaded === "1") {
          resolve();
          return;
        }

        existing.addEventListener("load", () => resolve(), { once: true });
        existing.addEventListener(
          "error",
          () => reject(new Error(`Failed to load ${src}`)),
          { once: true }
        );
        return;
      }

      const script = document.createElement("script");
      script.src = src;
      script.dataset.dynamicSrc = src;
      script.onload = () => {
        script.dataset.loaded = "1";
        resolve();
      };
      script.onerror = () => reject(new Error(`Failed to load ${src}`));
      document.head.appendChild(script);
    });
  }

  global.NextTrainScripts = {
    loadScriptOnce,
    waitForCapacitor,
  };
})(window);
